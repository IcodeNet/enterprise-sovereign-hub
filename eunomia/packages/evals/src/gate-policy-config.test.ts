import test from "node:test";
import assert from "node:assert/strict";
import { buildGatePolicyConfigFromEnv, buildGatePolicyFromEnv } from "./gate-policy-config.js";

test("buildGatePolicyFromEnv keeps defaults when env is empty", () => {
  const policy = buildGatePolicyFromEnv({});

  assert.deepEqual(policy, {
    minPassRate: 1,
    maxHighRiskFailures: 0,
    minFamilyPassRate: 1,
    minRightToolRate: 1,
    minReviewerCalibrationAgreementRate: 0.8,
    minReviewerCalibrationDecisions: 3,
  });
});

test("buildGatePolicyFromEnv accepts valid overrides", () => {
  const policy = buildGatePolicyFromEnv({
    EUNOMIA_MIN_PASS_RATE: "0.95",
    EUNOMIA_MAX_HIGH_RISK_FAILURES: "1",
    EUNOMIA_MIN_FAMILY_PASS_RATE: "0.9",
    EUNOMIA_MIN_RIGHT_TOOL_RATE: "0.98",
    EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE: "0.85",
    EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS: "5",
  });

  assert.deepEqual(policy, {
    minPassRate: 0.95,
    maxHighRiskFailures: 1,
    minFamilyPassRate: 0.9,
    minRightToolRate: 0.98,
    minReviewerCalibrationAgreementRate: 0.85,
    minReviewerCalibrationDecisions: 5,
  });
});

test("buildGatePolicyConfigFromEnv falls back and warns on invalid values", () => {
  const config = buildGatePolicyConfigFromEnv({
    EUNOMIA_MIN_PASS_RATE: "abc",
    EUNOMIA_MAX_HIGH_RISK_FAILURES: "1.2",
    EUNOMIA_MIN_FAMILY_PASS_RATE: "1.5",
    EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE: "-0.1",
    EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS: "0",
  });

  assert.deepEqual(config.policy, {
    minPassRate: 1,
    maxHighRiskFailures: 0,
    minFamilyPassRate: 1,
    minRightToolRate: 1,
    minReviewerCalibrationAgreementRate: 0.8,
    minReviewerCalibrationDecisions: 3,
  });
  assert.deepEqual(
    config.warnings.map((warning) => ({ envVar: warning.envVar, reason: warning.reason })),
    [
      { envVar: "EUNOMIA_MIN_PASS_RATE", reason: "not_numeric" },
      { envVar: "EUNOMIA_MAX_HIGH_RISK_FAILURES", reason: "not_integer" },
      { envVar: "EUNOMIA_MIN_FAMILY_PASS_RATE", reason: "above_max" },
      { envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE", reason: "below_min" },
      { envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS", reason: "below_min" },
    ],
  );
});
