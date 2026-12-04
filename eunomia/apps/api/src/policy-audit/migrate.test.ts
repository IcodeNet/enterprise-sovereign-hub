import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  assertPolicyAuditCliMigrateBackupPath,
  assertPolicyAuditCliMigrateBackupPathPresent,
  assertPolicyAuditCliMigratedEntries,
  assertPolicyAuditCliMigratePath,
  assertPolicyAuditCliRejectedExtraPositionalPath,
  assertPolicyAuditCliRejectedMigrationFailed,
  assertPolicyAuditCliRejectedMissingExplicitAuditPath,
  assertPolicyAuditCliRejectedMissingPathValue,
  assertPolicyAuditCliMigrateVerificationOk,
  assertPolicyAuditCliRejectedUnknownFlag,
  type PolicyAuditCliMigratePayload,
  type PolicyAuditCliMigrateVerificationPayload,
  runPolicyAuditMigrateCliSuccessAndParse,
  runPolicyAuditMigrateCli,
} from "./cli-test-helpers.js";
import { assertPolicyAuditTextContainsTraceId, legacyPolicyAuditJson } from "./test-fixtures.js";

test("policy-audit migrate CLI accepts positional path via -- passthrough", async () => {
  await withTempDir("eunomia-policy-cli-", async (dir) => {
    const auditPath = join(dir, "legacy-policy-audit.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");

    const parsed = await runPolicyAuditMigrateCliSuccessAndParse<PolicyAuditCliMigratePayload>(
      ["--", auditPath],
      resolve("."),
    );

    assertPolicyAuditCliMigratePath(parsed, auditPath);
    assertPolicyAuditCliMigratedEntries(parsed, 1);
    assertPolicyAuditCliMigrateVerificationOk(parsed);
    assertPolicyAuditCliMigrateBackupPathPresent(parsed);
  });
});

test("policy-audit migrate CLI fails when --backup is used without explicit audit path", async () => {
  const result = await runPolicyAuditMigrateCli(["--backup", "custom-backup.jsonl"], resolve("."));
  assertPolicyAuditCliRejectedMissingExplicitAuditPath(result);
});

test("policy-audit migrate CLI rejects unknown flags", async () => {
  const result = await runPolicyAuditMigrateCli(["--wat"], resolve("."));
  assertPolicyAuditCliRejectedUnknownFlag(result);
});

test("policy-audit migrate CLI supports --no-backup and returns null backupPath", async () => {
  await withTempDir("eunomia-policy-cli-", async (dir) => {
    const auditPath = join(dir, "legacy-policy-audit.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");

    const parsed =
      await runPolicyAuditMigrateCliSuccessAndParse<PolicyAuditCliMigrateVerificationPayload>(
        [auditPath, "--no-backup"],
        resolve("."),
      );
    assertPolicyAuditCliMigrateBackupPath(parsed, null);
    assertPolicyAuditCliMigrateVerificationOk(parsed);
  });
});

test("policy-audit migrate CLI supports --backup <path> when audit path is explicit", async () => {
  await withTempDir("eunomia-policy-cli-", async (dir) => {
    const auditPath = join(dir, "legacy-policy-audit.jsonl");
    const backupPath = join(dir, "custom-backup.jsonl");
    await writeFile(auditPath, `${legacyPolicyAuditJson("trace-1")}\n`, "utf8");

    const parsed =
      await runPolicyAuditMigrateCliSuccessAndParse<PolicyAuditCliMigrateVerificationPayload>(
        [auditPath, "--backup", backupPath],
        resolve("."),
      );
    assertPolicyAuditCliMigrateBackupPath(parsed, backupPath);
    assertPolicyAuditCliMigrateVerificationOk(parsed);
    const backup = await readFile(backupPath, "utf8");
    assertPolicyAuditTextContainsTraceId(backup, "trace-1");
  });
});

test("policy-audit migrate CLI rejects --backup without a value", async () => {
  const result = await runPolicyAuditMigrateCli(["/tmp/fake.jsonl", "--backup"], resolve("."));
  assertPolicyAuditCliRejectedMissingPathValue(result, "--backup");
});

test("policy-audit migrate CLI rejects more than one positional path", async () => {
  const result = await runPolicyAuditMigrateCli(["a.jsonl", "b.jsonl"], resolve("."));
  assertPolicyAuditCliRejectedExtraPositionalPath(result);
});

test("policy-audit migrate CLI exits 2 when audit file cannot be read", async () => {
  await withTempDir("eunomia-policy-cli-", async (dir) => {
    const missingPath = join(dir, "missing-policy-audit.jsonl");
    const result = await runPolicyAuditMigrateCli([missingPath], resolve("."));
    assertPolicyAuditCliRejectedMigrationFailed(result);
  });
});
