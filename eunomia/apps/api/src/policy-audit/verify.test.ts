import test from "node:test";
import { join, resolve } from "node:path";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  assertPolicyAuditCliRejectedExtraPositionalPath,
  assertPolicyAuditCliRejectedUnknownFlag,
  runPolicyAuditVerifyCliFailureAndParse,
  runPolicyAuditVerifyCliSuccessAndParse,
  type PolicyAuditCliVerificationPayload,
  type PolicyAuditCliVerifyPayload,
  runPolicyAuditVerifyCli,
} from "./cli-test-helpers.js";
import {
  assertPolicyAuditEntries,
  assertPolicyAuditVerificationClean,
  assertPolicyAuditVerificationFailedWithMissingAuditFile,
} from "./issue-assertions.js";

test("policy-audit verify CLI rejects unknown flags", async () => {
  const result = await runPolicyAuditVerifyCli(["--wat"], resolve("."));
  assertPolicyAuditCliRejectedUnknownFlag(result);
});

test("policy-audit verify CLI rejects more than one positional path", async () => {
  const result = await runPolicyAuditVerifyCli(["a.jsonl", "b.jsonl"], resolve("."));
  assertPolicyAuditCliRejectedExtraPositionalPath(result);
});

test("policy-audit verify CLI succeeds on missing file when --allow-missing is set", async () => {
  await withTempDir("eunomia-policy-verify-cli-", async (dir) => {
    const missingPath = join(dir, "missing-policy-audit.jsonl");
    const parsed = await runPolicyAuditVerifyCliSuccessAndParse<PolicyAuditCliVerifyPayload>(
      [missingPath, "--allow-missing"],
      resolve("."),
    );
    assertPolicyAuditVerificationClean(parsed);
    assertPolicyAuditEntries(parsed, 0);
  });
});

test("policy-audit verify CLI fails on missing file by default", async () => {
  await withTempDir("eunomia-policy-verify-cli-", async (dir) => {
    const missingPath = join(dir, "missing-policy-audit.jsonl");
    const parsed = await runPolicyAuditVerifyCliFailureAndParse<PolicyAuditCliVerificationPayload>(
      [missingPath],
      resolve("."),
    );
    assertPolicyAuditVerificationFailedWithMissingAuditFile(parsed);
  });
});
