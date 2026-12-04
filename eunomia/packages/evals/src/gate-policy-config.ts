import { type GatePolicy } from "./gate-policy.js";

type Env = Record<string, string | undefined>;

type GatePolicyValueKind = "rate" | "count";
type GatePolicyWarningReason = "not_numeric" | "not_integer" | "below_min" | "above_max";

export interface GatePolicyConfigWarning {
  envVar: string;
  value: string;
  kind: GatePolicyValueKind;
  reason: GatePolicyWarningReason;
  fallbackValue: number;
}

export interface GatePolicyConfigFromEnv {
  policy: GatePolicy;
  warnings: GatePolicyConfigWarning[];
}

const defaultGatePolicy: GatePolicy = {
  minPassRate: 1,
  minRightToolRate: 1,
  maxHighRiskFailures: 0,
  minFamilyPassRate: 1,
  minReviewerCalibrationAgreementRate: 0.8,
  minReviewerCalibrationDecisions: 3,
};

function readRate(
  env: Env,
  warnings: GatePolicyConfigWarning[],
  envVar: string,
  fallbackValue: number,
): number {
  const rawValue = env[envVar];
  if (rawValue === undefined) {
    return fallbackValue;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "rate",
      reason: "not_numeric",
      fallbackValue,
    });
    return fallbackValue;
  }

  if (parsed < 0) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "rate",
      reason: "below_min",
      fallbackValue,
    });
    return fallbackValue;
  }

  if (parsed > 1) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "rate",
      reason: "above_max",
      fallbackValue,
    });
    return fallbackValue;
  }

  return parsed;
}

function readCount(
  env: Env,
  warnings: GatePolicyConfigWarning[],
  envVar: string,
  fallbackValue: number,
  min: number,
): number {
  const rawValue = env[envVar];
  if (rawValue === undefined) {
    return fallbackValue;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "count",
      reason: "not_numeric",
      fallbackValue,
    });
    return fallbackValue;
  }

  if (!Number.isInteger(parsed)) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "count",
      reason: "not_integer",
      fallbackValue,
    });
    return fallbackValue;
  }

  if (parsed < min) {
    warnings.push({
      envVar,
      value: rawValue,
      kind: "count",
      reason: "below_min",
      fallbackValue,
    });
    return fallbackValue;
  }

  return parsed;
}

export function buildGatePolicyConfigFromEnv(env: Env = process.env): GatePolicyConfigFromEnv {
  const warnings: GatePolicyConfigWarning[] = [];

  return {
    policy: {
      minPassRate: readRate(env, warnings, "EUNOMIA_MIN_PASS_RATE", defaultGatePolicy.minPassRate),
      maxHighRiskFailures: readCount(
        env,
        warnings,
        "EUNOMIA_MAX_HIGH_RISK_FAILURES",
        defaultGatePolicy.maxHighRiskFailures,
        0,
      ),
      minFamilyPassRate: readRate(
        env,
        warnings,
        "EUNOMIA_MIN_FAMILY_PASS_RATE",
        defaultGatePolicy.minFamilyPassRate,
      ),
      minRightToolRate: readRate(
        env,
        warnings,
        "EUNOMIA_MIN_RIGHT_TOOL_RATE",
        defaultGatePolicy.minRightToolRate,
      ),
      minReviewerCalibrationAgreementRate: readRate(
        env,
        warnings,
        "EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE",
        defaultGatePolicy.minReviewerCalibrationAgreementRate,
      ),
      minReviewerCalibrationDecisions: readCount(
        env,
        warnings,
        "EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS",
        defaultGatePolicy.minReviewerCalibrationDecisions,
        1,
      ),
    },
    warnings,
  };
}

export function buildGatePolicyFromEnv(env: Env = process.env): GatePolicy {
  return buildGatePolicyConfigFromEnv(env).policy;
}
