import test from "node:test";
import { link, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  assertPolicyAuditCliAnchorPath,
  assertPolicyAuditCliRejectedMissingPathValue,
  assertPolicyAuditCliRejectedUnknownFlag,
  runPolicyAuditAnchorCli,
  runPolicyAuditAnchorCliSuccessAndParse,
  runPolicyAuditAnchorCliSuccess,
  runPolicyAuditMigrateCliSuccess,
  runPolicyAuditVerifyAnchorCliFailureAndParse,
  runPolicyAuditVerifyAnchorCliSuccessAndParse,
  runPolicyAuditVerifyAnchorCli,
  type PolicyAuditCliAnchorVerifyLineIssuesPayload,
  type PolicyAuditCliAnchorVerifyPayload,
  type PolicyAuditCliAnchorWritePayload,
  type PolicyAuditCliVerificationPayload,
} from "./cli-test-helpers.js";
import {
  assertPolicyAuditVerificationFailedWithAnchorEntriesRegression,
  assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement,
  assertPolicyAuditVerificationFailedWithAnchorPathCanonicalizationFailureAndNoAnchorRecord,
  assertPolicyAuditVerificationFailedWithMissingAnchorFile,
  assertPolicyAuditVerificationBothClean,
  assertPolicyAuditVerificationClean,
  assertPolicyAuditVerificationCleanWithAnchoredEntries,
  assertPolicyAuditVerificationFailedWithMalformedAnchorLine,
  assertPolicyAuditVerificationFailedWithNoAnchorRecordForAuditPath,
} from "./issue-assertions.js";
import {
  legacyPolicyAuditJson,
  parsePolicyAuditJsonObject,
  readFirstPolicyAuditJsonLine,
  readPolicyAuditJsonLines,
} from "./test-fixtures.js";

test("policy-audit anchor CLI writes anchor and verify-anchor passes after append", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const current = await readFile(auditPath, "utf8");
    await writeFile(auditPath, `${current}${legacyPolicyAuditJson("trace-2")}\n`, "utf8");

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    const parsed =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliAnchorVerifyPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationCleanWithAnchoredEntries(parsed, 1);
  });
});

test("policy-audit verify-anchor exits 1 when anchor file is missing", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "missing.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithMissingAnchorFile(parsed);
  });
});

test("policy-audit verify-anchor exits 1 when no anchor record matches audit path", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    const differentAuditPath = join(dir, "different-policy-audit.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await writeFile(differentAuditPath, `${legacyPolicyAuditJson("trace-x")}\n`, "utf8");

    await runPolicyAuditMigrateCliSuccess([differentAuditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess(
      [differentAuditPath, "--anchor", anchorPath],
      resolve("."),
    );

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithNoAnchorRecordForAuditPath(parsed);
  });
});

test("policy-audit anchor CLI rejects missing --anchor value", async () => {
  const result = await runPolicyAuditAnchorCli(
    ["/tmp/fake-policy-audit.jsonl", "--anchor"],
    resolve("."),
  );
  assertPolicyAuditCliRejectedMissingPathValue(result, "--anchor");
});

test("policy-audit verify-anchor CLI rejects unknown flags", async () => {
  const result = await runPolicyAuditVerifyAnchorCli(["--wat"], resolve("."));
  assertPolicyAuditCliRejectedUnknownFlag(result);
});

test("policy-audit anchor CLI uses EUNOMIA_POLICY_AUDIT_ANCHOR_PATH when --anchor is omitted", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "env-anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    const parsed = await runPolicyAuditAnchorCliSuccessAndParse<PolicyAuditCliAnchorWritePayload>(
      [auditPath],
      resolve("."),
      {
        EUNOMIA_POLICY_AUDIT_ANCHOR_PATH: anchorPath,
      },
    );
    assertPolicyAuditCliAnchorPath(parsed, anchorPath);
  });
});

test("policy-audit verify-anchor exits 1 when anchor file has malformed lines", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    await writeFile(anchorPath, `not-json\n${await readFile(anchorPath, "utf8")}`, "utf8");

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithMalformedAnchorLine(parsed);
  });
});

test("policy-audit verify-anchor succeeds when anchored audit file has no trailing newline", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    const trimmed = (await readFile(auditPath, "utf8")).trimEnd();
    await writeFile(auditPath, trimmed, "utf8");

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const parsed =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationClean(parsed);
  });
});

test("policy-audit verify-anchor succeeds for symlink alias path and real path", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const aliasPath = join(dir, "policy-audit.alias.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await symlink(auditPath, aliasPath);

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const parsedReal =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    const parsedAlias =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliVerificationPayload>(
        [aliasPath, "--anchor", anchorPath],
        resolve("."),
      );

    assertPolicyAuditVerificationBothClean(parsedReal, parsedAlias);
  });
});

test("policy-audit verify-anchor succeeds for hardlink alias path and real path", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const hardlinkPath = join(dir, "policy-audit.hardlink.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await link(auditPath, hardlinkPath);

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([hardlinkPath, "--anchor", anchorPath], resolve("."));

    const parsedReal =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    const parsedHardlink =
      await runPolicyAuditVerifyAnchorCliSuccessAndParse<PolicyAuditCliVerificationPayload>(
        [hardlinkPath, "--anchor", anchorPath],
        resolve("."),
      );

    assertPolicyAuditVerificationBothClean(parsedReal, parsedHardlink);
  });
});

test("policy-audit verify-anchor exits 1 when matching anchor entries regress", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const currentAudit = await readFile(auditPath, "utf8");
    await writeFile(auditPath, `${currentAudit}${legacyPolicyAuditJson("trace-2")}\n`, "utf8");

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const [firstLine, secondLine] = await readPolicyAuditJsonLines(anchorPath);
    await writeFile(anchorPath, `${firstLine}\n${secondLine}\n${firstLine}\n`, "utf8");

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliAnchorVerifyLineIssuesPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithAnchorEntriesRegression(parsed, {
      expectedLine: 3,
      expectedAnchoredEntries: 2,
      previousMatchingAnchorEntries: 2,
      regressedMatchingAnchorEntries: 1,
    });
  });
});

test("policy-audit verify-anchor exits 1 when same-entry anchors disagree on hash evidence", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await writeFile(
      auditPath,
      `${await readFile(auditPath, "utf8")}${legacyPolicyAuditJson("trace-2")}\n`,
      "utf8",
    );

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const firstLine = await readFirstPolicyAuditJsonLine(anchorPath);
    const conflictingAnchor = parsePolicyAuditJsonObject(firstLine);
    conflictingAnchor.anchorId = "conflicting-anchor";
    conflictingAnchor.entryHash = "f".repeat(64);
    await writeFile(anchorPath, `${firstLine}\n${JSON.stringify(conflictingAnchor)}\n`, "utf8");

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliAnchorVerifyLineIssuesPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement(parsed, {
      expectedLine: 2,
      expectedAnchoredEntries: 2,
      matchingAnchorEntries: 2,
    });
  });
});

test("policy-audit verify-anchor exits 1 when same-entry anchors disagree on file hash", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await writeFile(
      auditPath,
      `${await readFile(auditPath, "utf8")}${legacyPolicyAuditJson("trace-2")}\n`,
      "utf8",
    );

    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const firstLine = await readFirstPolicyAuditJsonLine(anchorPath);
    const conflictingAnchor = parsePolicyAuditJsonObject(firstLine);
    conflictingAnchor.anchorId = "conflicting-file-hash-anchor";
    conflictingAnchor.fileSha256 = "e".repeat(64);
    await writeFile(anchorPath, `${firstLine}\n${JSON.stringify(conflictingAnchor)}\n`, "utf8");

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliAnchorVerifyLineIssuesPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement(parsed, {
      expectedLine: 2,
      expectedAnchoredEntries: 2,
      matchingAnchorEntries: 2,
    });
  });
});

test("policy-audit verify-anchor exits 1 when anchor auditPath canonicalization fails", async () => {
  await withTempDir("eunomia-policy-anchor-cli-", async (dir) => {
    const auditPath = join(dir, "policy-audit.jsonl");
    const anchorPath = join(dir, "policy-audit.anchor.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");
    await runPolicyAuditMigrateCliSuccess([auditPath, "--no-backup"], resolve("."));

    await runPolicyAuditAnchorCliSuccess([auditPath, "--anchor", anchorPath], resolve("."));

    const line = await readFirstPolicyAuditJsonLine(anchorPath);
    const parsedAnchor = parsePolicyAuditJsonObject(line);
    parsedAnchor.auditPath = "/dev/null/not-a-real-audit-path";
    await writeFile(anchorPath, `${JSON.stringify(parsedAnchor)}\n`, "utf8");

    const parsed =
      await runPolicyAuditVerifyAnchorCliFailureAndParse<PolicyAuditCliVerificationPayload>(
        [auditPath, "--anchor", anchorPath],
        resolve("."),
      );
    assertPolicyAuditVerificationFailedWithAnchorPathCanonicalizationFailureAndNoAnchorRecord(
      parsed,
    );
  });
});
