import test from "node:test";
import assert from "node:assert/strict";
import { buildPolicyAuditSloPolicyConfigFromEnv } from "./policy-audit-slo-policy.js";

test("buildPolicyAuditSloPolicyConfigFromEnv keeps defaults when env is empty", () => {
  const config = buildPolicyAuditSloPolicyConfigFromEnv({});

  assert.deepEqual(config.policy, {
    maxIssues: 0,
    requireFile: false,
    enforced: false,
  });
  assert.deepEqual(config.warnings, []);
});

test("buildPolicyAuditSloPolicyConfigFromEnv accepts valid overrides", () => {
  const config = buildPolicyAuditSloPolicyConfigFromEnv({
    EUNOMIA_POLICY_AUDIT_MAX_ISSUES: "2",
    EUNOMIA_POLICY_AUDIT_REQUIRE_FILE: "true",
    EUNOMIA_POLICY_AUDIT_SLO_ENFORCED: "true",
  });

  assert.deepEqual(config.policy, {
    maxIssues: 2,
    requireFile: true,
    enforced: true,
  });
  assert.deepEqual(config.warnings, []);
});

test("buildPolicyAuditSloPolicyConfigFromEnv falls back and reports warnings", () => {
  const config = buildPolicyAuditSloPolicyConfigFromEnv({
    EUNOMIA_POLICY_AUDIT_MAX_ISSUES: "NaN",
    EUNOMIA_POLICY_AUDIT_REQUIRE_FILE: "yes",
    EUNOMIA_POLICY_AUDIT_SLO_ENFORCED: "1",
  });

  assert.deepEqual(config.policy, {
    maxIssues: 0,
    requireFile: false,
    enforced: false,
  });
  assert.deepEqual(
    config.warnings.map((warning) => ({
      envVar: warning.envVar,
      reason: warning.reason,
    })),
    [
      { envVar: "EUNOMIA_POLICY_AUDIT_MAX_ISSUES", reason: "not_numeric" },
      { envVar: "EUNOMIA_POLICY_AUDIT_REQUIRE_FILE", reason: "not_boolean" },
      { envVar: "EUNOMIA_POLICY_AUDIT_SLO_ENFORCED", reason: "not_boolean" },
    ],
  );
});

test("buildPolicyAuditSloPolicyConfigFromEnv rejects negative max issues", () => {
  const config = buildPolicyAuditSloPolicyConfigFromEnv({
    EUNOMIA_POLICY_AUDIT_MAX_ISSUES: "-1",
  });

  assert.equal(config.policy.maxIssues, 0);
  assert.deepEqual(config.warnings, [
    {
      envVar: "EUNOMIA_POLICY_AUDIT_MAX_ISSUES",
      value: "-1",
      reason: "below_min",
      fallbackValue: 0,
    },
  ]);
});
