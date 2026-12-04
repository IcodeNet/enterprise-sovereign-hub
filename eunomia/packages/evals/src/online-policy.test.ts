import test from "node:test";
import assert from "node:assert/strict";
import { buildOnlinePolicyConfigFromEnv, buildOnlinePolicyFromEnv } from "./online-policy.js";
import { defaultOnlinePolicy } from "./online-drift-evaluator.js";

test("buildOnlinePolicyFromEnv keeps defaults when env is empty", () => {
  const policy = buildOnlinePolicyFromEnv({});
  assert.deepEqual(policy, defaultOnlinePolicy);
});

test("buildOnlinePolicyFromEnv accepts valid overrides", () => {
  const policy = buildOnlinePolicyFromEnv({
    EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE: "0.9",
    EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES: "2",
    EUNOMIA_ONLINE_MAX_CONSECUTIVE_GATE_FAILURES: "4",
    EUNOMIA_ONLINE_LOOKBACK_EVENT_COUNT: "30",
    EUNOMIA_ONLINE_MAX_WINDOW_PRIMARY_ATTEMPT_RATE: "0.1",
    EUNOMIA_ONLINE_MAX_WINDOW_FALLBACK_RATE: "0.2",
    EUNOMIA_ONLINE_MAX_WINDOW_DEGRADED_RATE: "0.3",
    EUNOMIA_ONLINE_MAX_WINDOW_CIRCUIT_OPEN_RATE: "0.4",
    EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS: "5",
    EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE: "0.85",
    EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS: "6",
    EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE: "0.25",
    EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED: "7",
    EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE: "0.15",
    EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS: "9",
    EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE: "0.45",
    EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER: "0.05",
    EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER: "2",
  });

  assert.equal(policy.minWindowPassRate, 0.9);
  assert.equal(policy.maxWindowHighRiskFailures, 2);
  assert.equal(policy.maxConsecutiveGateFailures, 4);
  assert.equal(policy.lookbackEventCount, 30);
  assert.equal(policy.maxWindowPrimaryAttemptRate, 0.1);
  assert.equal(policy.maxWindowFallbackRate, 0.2);
  assert.equal(policy.maxWindowDegradedRate, 0.3);
  assert.equal(policy.maxWindowCircuitOpenRate, 0.4);
  assert.equal(policy.minReviewerComparableDecisions, 5);
  assert.equal(policy.minReviewerAgreementRate, 0.85);
  assert.equal(policy.minRubricScoredDecisions, 6);
  assert.equal(policy.maxRubricUnscoredRate, 0.25);
  assert.equal(policy.minPolicyComplianceScored, 7);
  assert.equal(policy.maxPolicyComplianceFailRate, 0.15);
  assert.equal(policy.minCalibrationWarningDecisions, 9);
  assert.equal(policy.maxCalibrationWarningNonAcceptedRate, 0.45);
  assert.equal(policy.revalidationRateBuffer, 0.05);
  assert.equal(policy.revalidationCountBuffer, 2);
});

test("buildOnlinePolicyFromEnv falls back on invalid or out-of-range values", () => {
  const policy = buildOnlinePolicyFromEnv({
    EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE: "1.5",
    EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES: "2.4",
    EUNOMIA_ONLINE_MAX_CONSECUTIVE_GATE_FAILURES: "0",
    EUNOMIA_ONLINE_LOOKBACK_EVENT_COUNT: "NaN",
    EUNOMIA_ONLINE_MAX_WINDOW_PRIMARY_ATTEMPT_RATE: "-0.1",
    EUNOMIA_ONLINE_MAX_WINDOW_FALLBACK_RATE: "abc",
    EUNOMIA_ONLINE_MAX_WINDOW_DEGRADED_RATE: "2",
    EUNOMIA_ONLINE_MAX_WINDOW_CIRCUIT_OPEN_RATE: "Infinity",
    EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS: "0",
    EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE: "-1",
    EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS: "1.2",
    EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE: "2",
    EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED: "-3",
    EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE: "-0.5",
    EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS: "0",
    EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE: "-0.1",
    EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER: "1.5",
    EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER: "x",
  });

  assert.deepEqual(policy, defaultOnlinePolicy);
});

test("buildOnlinePolicyConfigFromEnv returns warnings for invalid values", () => {
  const config = buildOnlinePolicyConfigFromEnv({
    EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE: "nope",
    EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES: "2.5",
    EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE: "2",
    EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS: "0",
    EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS: "1.2",
    EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE: "2",
    EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER: "-0.1",
    EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER: "1.2",
  });

  assert.deepEqual(
    config.warnings.map((warning) => ({
      envVar: warning.envVar,
      reason: warning.reason,
    })),
    [
      { envVar: "EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE", reason: "not_numeric" },
      { envVar: "EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES", reason: "not_integer" },
      { envVar: "EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE", reason: "above_max" },
      { envVar: "EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS", reason: "below_min" },
      { envVar: "EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS", reason: "not_integer" },
      {
        envVar: "EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE",
        reason: "above_max",
      },
      { envVar: "EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER", reason: "below_min" },
      { envVar: "EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER", reason: "not_integer" },
    ],
  );
  assert.equal(config.policy.minWindowPassRate, defaultOnlinePolicy.minWindowPassRate);
  assert.equal(
    config.policy.maxWindowHighRiskFailures,
    defaultOnlinePolicy.maxWindowHighRiskFailures,
  );
  assert.equal(
    config.policy.minReviewerAgreementRate,
    defaultOnlinePolicy.minReviewerAgreementRate,
  );
  assert.equal(
    config.policy.minRubricScoredDecisions,
    defaultOnlinePolicy.minRubricScoredDecisions,
  );
});
