import test from "node:test";
import assert from "node:assert/strict";
import { link, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  markPolicyAuditLockAsStale,
  writeHeldPolicyAuditLock,
  writePolicyAuditLockMetadata,
} from "./lock-test-helpers.js";
import {
  assertPolicyAuditAnchoredEntryHash,
  assertPolicyAuditEntries,
  assertPolicyAuditMigrationBackupPath,
  assertPolicyAuditMigrationBackupPathPresent,
  assertPolicyAuditMigratedEntries,
  assertPolicyAuditVerificationBothClean,
  assertPolicyAuditVerificationClean,
  assertPolicyAuditVerificationCleanWithAnchoredEntries,
  assertPolicyAuditVerificationFailedWithAnchorEntriesRegression,
  assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement,
  assertPolicyAuditVerificationFailedWithAnchorPathCanonicalizationFailureAndNoAnchorRecord,
  assertPolicyAuditVerificationFailedWithAnchoredFileSha256PrefixMismatch,
  assertPolicyAuditVerificationFailedWithEntryHashContentMismatch,
  assertPolicyAuditVerificationFailedWithMalformedAnchorLine,
  assertPolicyAuditVerificationFailedWithMissingAuditFile,
  assertPolicyAuditVerificationFailedWithReasonIncludes,
} from "./issue-assertions.js";
import {
  JsonlPolicyAuditStore,
  migrateLegacyPolicyAuditChain,
  verifyPolicyAuditAgainstLatestAnchor,
  verifyPolicyAuditChain,
  writePolicyAuditAnchor,
} from "./store.js";
import {
  assertPolicyAuditEntryHashSha256,
  assertPolicyAuditHashChainLinks,
  assertPolicyAuditJsonLineCount,
  assertPolicyAuditObjectAuditPath,
  assertPolicyAuditMigrationRejectsEntryHashContentMismatch,
  assertPolicyAuditMigrationRejectsMalformedEntryHash,
  assertPolicyAuditRejectsLockTimeout,
  assertPolicyAuditTextContainsTraceId,
  assertPolicyAuditTextExcludesEntryHash,
  assertPolicyAuditTextUnchanged,
  makePolicyAuditRecord,
  parsePolicyAuditJsonLines,
  parsePolicyAuditJsonObject,
  readFirstPolicyAuditJsonLine,
  readPolicyAuditJsonLines,
} from "./test-fixtures.js";

test("policy-audit store keeps a valid hash chain across concurrent store instances", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const storeA = new JsonlPolicyAuditStore(path);
    const storeB = new JsonlPolicyAuditStore(path);

    await Promise.all(
      Array.from({ length: 24 }, (_, index) => {
        const store = index % 2 === 0 ? storeA : storeB;
        return store.append(makePolicyAuditRecord(index));
      }),
    );

    const lines = await readPolicyAuditJsonLines(path);

    assertPolicyAuditJsonLineCount(lines, 24);

    const entries = parsePolicyAuditJsonLines<{
      previousEntryHash: string | null;
      entryHash: string;
    }>(lines);

    assertPolicyAuditHashChainLinks(entries);
  });
});

test("policy-audit store times out when lock cannot be acquired", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;
    const store = new JsonlPolicyAuditStore(path, {
      lockTimeoutMs: 60,
      lockRetryDelayMs: 10,
      staleLockMs: 60_000,
    });

    await writeHeldPolicyAuditLock(lockPath);
    await assertPolicyAuditRejectsLockTimeout(() => store.append(makePolicyAuditRecord(1)));
  });
});

test("policy-audit store does not steal a stale-looking lock when owner process is alive", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;
    const store = new JsonlPolicyAuditStore(path, {
      lockTimeoutMs: 80,
      lockRetryDelayMs: 10,
      staleLockMs: 1,
    });

    await writePolicyAuditLockMetadata(lockPath, {
      ownerToken: "owner-live",
      pid: process.pid,
      createdAt: new Date().toISOString(),
    });
    await markPolicyAuditLockAsStale(lockPath, 10_000);

    await assertPolicyAuditRejectsLockTimeout(() => store.append(makePolicyAuditRecord(3)));
  });
});

test("policy-audit store can clear a stale lock from a dead owner process", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;
    const store = new JsonlPolicyAuditStore(path, {
      lockTimeoutMs: 400,
      lockRetryDelayMs: 10,
      staleLockMs: 1,
    });

    await writePolicyAuditLockMetadata(lockPath, {
      ownerToken: "owner-dead",
      pid: 999_999_999,
      createdAt: new Date().toISOString(),
    });
    await markPolicyAuditLockAsStale(lockPath, 10_000);

    const appended = await store.append(makePolicyAuditRecord(4));
    assertPolicyAuditEntryHashSha256(appended.entryHash);
  });
});

test("policy-audit verifier accepts a valid chain", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));

    const result = await verifyPolicyAuditChain(path);
    assertPolicyAuditVerificationClean(result);
    assertPolicyAuditEntries(result, 2);
  });
});

test("policy-audit verifier reports tampering", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));

    const lines = await readPolicyAuditJsonLines(path);
    const second = parsePolicyAuditJsonObject(lines[1]);
    second.intent = "tampered";
    lines[1] = JSON.stringify(second);
    await writeFile(path, `${lines.join("\n")}\n`, "utf8");

    const result = await verifyPolicyAuditChain(path);
    assertPolicyAuditVerificationFailedWithEntryHashContentMismatch(result);
  });
});

test("policy-audit verifier fails when audit file is missing by default", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const missingPath = join(dir, "missing-policy-audit.jsonl");

    const result = await verifyPolicyAuditChain(missingPath);
    assertPolicyAuditVerificationFailedWithMissingAuditFile(result);
    assertPolicyAuditEntries(result, 0);
  });
});

test("policy-audit verifier can allow missing file via option", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const missingPath = join(dir, "missing-policy-audit.jsonl");

    const result = await verifyPolicyAuditChain(missingPath, { allowMissing: true });
    assertPolicyAuditVerificationClean(result);
    assertPolicyAuditEntries(result, 0);
  });
});

test("policy-audit migration backfills legacy pre-hash rows and produces a valid chain", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "legacy-policy-audit.jsonl");
    const backupPath = join(dir, "legacy-policy-audit.backup.jsonl");

    const legacyLines = [
      JSON.stringify(makePolicyAuditRecord(1)),
      JSON.stringify(makePolicyAuditRecord(2)),
    ].join("\n");
    await writeFile(path, `${legacyLines}\n`, "utf8");

    const preMigration = await verifyPolicyAuditChain(path);
    assertPolicyAuditVerificationFailedWithReasonIncludes(preMigration, "entryHash");

    const migration = await migrateLegacyPolicyAuditChain(path, { backupPath });
    assertPolicyAuditEntries(migration, 2);
    assertPolicyAuditMigratedEntries(migration, 2);
    assertPolicyAuditMigrationBackupPath(migration, backupPath);

    const backup = await readFile(backupPath, "utf8");
    assertPolicyAuditTextContainsTraceId(backup, "trace-1");
    assertPolicyAuditTextExcludesEntryHash(backup);

    const verified = await verifyPolicyAuditChain(path);
    assertPolicyAuditVerificationClean(verified);
    assertPolicyAuditEntries(verified, 2);
  });
});

test("policy-audit migration is a no-op for already hashed chain", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));

    const before = await readFile(path, "utf8");
    const migration = await migrateLegacyPolicyAuditChain(path);
    const after = await readFile(path, "utf8");

    assertPolicyAuditEntries(migration, 2);
    assertPolicyAuditMigratedEntries(migration, 0);
    assertPolicyAuditMigrationBackupPath(migration, null);
    assertPolicyAuditTextUnchanged(after, before);
  });
});

test("policy-audit migration fails closed when existing hashed rows are tampered", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));

    const lines = await readPolicyAuditJsonLines(path);
    const tampered = parsePolicyAuditJsonObject(lines[0]);
    tampered.intent = "tampered-intent";
    lines[0] = JSON.stringify(tampered);
    lines.push(JSON.stringify(makePolicyAuditRecord(2)));
    await writeFile(path, `${lines.join("\n")}\n`, "utf8");

    await assertPolicyAuditMigrationRejectsEntryHashContentMismatch(() =>
      migrateLegacyPolicyAuditChain(path),
    );

    const verified = await verifyPolicyAuditChain(path);
    assertPolicyAuditVerificationFailedWithEntryHashContentMismatch(verified);
  });
});

test("policy-audit migration fails closed when hashed row has malformed entryHash", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));

    const lines = await readPolicyAuditJsonLines(path);
    const tampered = parsePolicyAuditJsonObject(lines[0]);
    tampered.entryHash = "abc";
    lines[0] = JSON.stringify(tampered);
    lines.push(JSON.stringify(makePolicyAuditRecord(2)));
    await writeFile(path, `${lines.join("\n")}\n`, "utf8");

    await assertPolicyAuditMigrationRejectsMalformedEntryHash(() =>
      migrateLegacyPolicyAuditChain(path),
    );
  });
});

test("policy-audit migration acquires lock and times out when lock cannot be acquired", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;

    await writeFile(path, `${JSON.stringify(makePolicyAuditRecord(1))}\n`, "utf8");
    await writeHeldPolicyAuditLock(lockPath);

    await assertPolicyAuditRejectsLockTimeout(() =>
      migrateLegacyPolicyAuditChain(path, {
        lockTimeoutMs: 60,
        lockRetryDelayMs: 10,
        staleLockMs: 60_000,
      }),
    );
  });
});

test("policy-audit migration creates timestamped backup by default", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "legacy-policy-audit.jsonl");

    await writeFile(path, `${JSON.stringify(makePolicyAuditRecord(1))}\n`, "utf8");
    const migration = await migrateLegacyPolicyAuditChain(path);

    assertPolicyAuditMigratedEntries(migration, 1);
    const backupPath = assertPolicyAuditMigrationBackupPathPresent(migration);
    assert.match(backupPath, /\.legacy-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.jsonl$/);

    const backup = await readFile(backupPath, "utf8");
    assertPolicyAuditTextExcludesEntryHash(backup);
  });
});

test("policy-audit anchor verification passes after append-only growth", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    const anchor = await writePolicyAuditAnchor(path, anchorPath);
    assertPolicyAuditEntries(anchor, 2);

    await store.append(makePolicyAuditRecord(3));
    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationCleanWithAnchoredEntries(result, 2);
    assertPolicyAuditAnchoredEntryHash(result, anchor.entryHash);
  });
});

test("policy-audit anchor verification fails closed when matching anchor entries regress", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    const firstAnchor = await writePolicyAuditAnchor(path, anchorPath);
    await store.append(makePolicyAuditRecord(2));
    const secondAnchor = await writePolicyAuditAnchor(path, anchorPath);

    const anchorLines = await readPolicyAuditJsonLines(anchorPath);
    assertPolicyAuditJsonLineCount(anchorLines, 2);
    await writeFile(
      anchorPath,
      `${anchorLines.join("\n")}\n${JSON.stringify(firstAnchor)}\n`,
      "utf8",
    );

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditAnchoredEntryHash(result, secondAnchor.entryHash);
    assertPolicyAuditVerificationFailedWithAnchorEntriesRegression(result, {
      expectedLine: 3,
      expectedAnchoredEntries: secondAnchor.entries,
      previousMatchingAnchorEntries: secondAnchor.entries,
      regressedMatchingAnchorEntries: firstAnchor.entries,
    });
  });
});

test("policy-audit anchor verification fails closed when matching anchors with same entries disagree", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);

    const firstLine = await readFirstPolicyAuditJsonLine(anchorPath);
    const conflictingAnchor = parsePolicyAuditJsonObject(firstLine);
    conflictingAnchor.anchorId = "conflicting-anchor";
    conflictingAnchor.entryHash = "f".repeat(64);
    await writeFile(anchorPath, `${firstLine}\n${JSON.stringify(conflictingAnchor)}\n`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement(result, {
      expectedLine: 2,
      expectedAnchoredEntries: 2,
      matchingAnchorEntries: 2,
    });
  });
});

test("policy-audit anchor verification fails closed when matching anchors disagree on file hash", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);

    const firstLine = await readFirstPolicyAuditJsonLine(anchorPath);
    const conflictingAnchor = parsePolicyAuditJsonObject(firstLine);
    conflictingAnchor.anchorId = "conflicting-file-hash-anchor";
    conflictingAnchor.fileSha256 = "e".repeat(64);
    await writeFile(anchorPath, `${firstLine}\n${JSON.stringify(conflictingAnchor)}\n`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement(result, {
      expectedLine: 2,
      expectedAnchoredEntries: 2,
      matchingAnchorEntries: 2,
    });
  });
});

test("policy-audit anchor verification fails when anchored history is rewritten", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);

    const lines = await readPolicyAuditJsonLines(path);
    const first = parsePolicyAuditJsonObject(lines[0]);
    first.intent = "tampered-after-anchor";
    lines[0] = JSON.stringify(first);
    await writeFile(path, `${lines.join("\n")}\n`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithEntryHashContentMismatch(result);
  });
});

test("policy-audit anchor verification fails closed when anchor file contains malformed line", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);
    await writeFile(anchorPath, `not-json\n${await readFile(anchorPath, "utf8")}`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithMalformedAnchorLine(result);
  });
});

test("policy-audit anchor verification checks anchored fileSha256", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);

    const firstLine = await readFirstPolicyAuditJsonLine(anchorPath);
    const anchor = parsePolicyAuditJsonObject(firstLine);
    anchor.fileSha256 = "0".repeat(64);
    await writeFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithAnchoredFileSha256PrefixMismatch(result);
  });
});

test("policy-audit anchor verification accepts anchored file without trailing newline", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    const current = await readFile(path, "utf8");
    await writeFile(path, current.trimEnd(), "utf8");

    await writePolicyAuditAnchor(path, anchorPath);
    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);

    assertPolicyAuditVerificationCleanWithAnchoredEntries(result, 1);
  });
});

test("policy-audit anchor verification matches symlink and real paths for auditPath", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const symlinkPath = join(dir, "policy-audit.alias.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await symlink(path, symlinkPath);

    await writePolicyAuditAnchor(path, anchorPath);
    const line = await readFirstPolicyAuditJsonLine(anchorPath);
    const anchor = parsePolicyAuditJsonObject(line);
    anchor.auditPath = symlinkPath;
    await writeFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8");

    const viaRealPath = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    const viaSymlinkPath = await verifyPolicyAuditAgainstLatestAnchor(symlinkPath, anchorPath);

    assertPolicyAuditVerificationBothClean(viaRealPath, viaSymlinkPath);
  });
});

test("policy-audit anchor write stores canonical auditPath when called with symlink path", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const symlinkPath = join(dir, "policy-audit.alias.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await symlink(path, symlinkPath);

    const anchor = await writePolicyAuditAnchor(symlinkPath, anchorPath);
    const canonicalPath = await realpath(path);
    assertPolicyAuditObjectAuditPath(anchor, canonicalPath);

    const line = await readFirstPolicyAuditJsonLine(anchorPath);
    const parsed = parsePolicyAuditJsonObject(line);
    assertPolicyAuditObjectAuditPath(parsed, canonicalPath);
  });
});

test("policy-audit anchor verification fails closed when anchor auditPath canonicalization fails", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await writePolicyAuditAnchor(path, anchorPath);

    const line = await readFirstPolicyAuditJsonLine(anchorPath);
    const anchor = parsePolicyAuditJsonObject(line);
    anchor.auditPath = "/dev/null/not-a-real-audit-path";
    await writeFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8");

    const result = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    assertPolicyAuditVerificationFailedWithAnchorPathCanonicalizationFailureAndNoAnchorRecord(
      result,
    );
  });
});

test("policy-audit anchor verification matches hardlink and real paths for auditPath", async () => {
  await withTempDir("eunomia-policy-store-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const hardlinkPath = join(dir, "policy-audit.hardlink.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const store = new JsonlPolicyAuditStore(path);

    await store.append(makePolicyAuditRecord(1));
    await store.append(makePolicyAuditRecord(2));
    await link(path, hardlinkPath);

    await writePolicyAuditAnchor(path, anchorPath);
    const line = await readFirstPolicyAuditJsonLine(anchorPath);
    const anchor = parsePolicyAuditJsonObject(line);
    anchor.auditPath = hardlinkPath;
    await writeFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8");

    const viaRealPath = await verifyPolicyAuditAgainstLatestAnchor(path, anchorPath);
    const viaHardlinkPath = await verifyPolicyAuditAgainstLatestAnchor(hardlinkPath, anchorPath);

    assertPolicyAuditVerificationBothClean(viaRealPath, viaHardlinkPath);
  });
});
