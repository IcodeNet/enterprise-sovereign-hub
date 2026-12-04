import { defaultOnlinePolicy, type OnlinePolicy } from "./online-drift-evaluator.js";

type Env = Record<string, string | undefined>;

type PolicyValueKind = "rate" | "count";
type PolicyWarningReason = "not_numeric" | "not_integer" | "below_min" | "above_max";

export interface OnlinePolicyConfigWarning {
  envVar: string;
  value: string;
  kind: PolicyValueKind;
  reason: PolicyWarningReason;
  fallbackValue: number;
}

export interface OnlinePolicyConfigFromEnv {
  policy: OnlinePolicy;
  warnings: OnlinePolicyConfigWarning[];
}

function readRate(
  env: Env,
  warnings: OnlinePolicyConfigWarning[],
  name: string,
  fallback: number,
  options?: { min?: number; max?: number },
): number {
  const rawValue = env[name];
  if (rawValue === undefined) {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "rate",
      reason: "not_numeric",
      fallbackValue: fallback,
    });
    return fallback;
  }

  const min = options?.min;
  if (min !== undefined && parsed < min) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "rate",
      reason: "below_min",
      fallbackValue: fallback,
    });
    return fallback;
  }

  const max = options?.max;
  if (max !== undefined && parsed > max) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "rate",
      reason: "above_max",
      fallbackValue: fallback,
    });
    return fallback;
  }

  return parsed;
}

function readCount(
  env: Env,
  warnings: OnlinePolicyConfigWarning[],
  name: string,
  fallback: number,
  options?: { min?: number },
): number {
  const rawValue = env[name];
  if (rawValue === undefined) {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "count",
      reason: "not_numeric",
      fallbackValue: fallback,
    });
    return fallback;
  }

  if (!Number.isInteger(parsed)) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "count",
      reason: "not_integer",
      fallbackValue: fallback,
    });
    return fallback;
  }

  const min = options?.min;
  if (min !== undefined && parsed < min) {
    warnings.push({
      envVar: name,
      value: rawValue,
      kind: "count",
      reason: "below_min",
      fallbackValue: fallback,
    });
    return fallback;
  }

  return parsed;
}

export function buildOnlinePolicyConfigFromEnv(env: Env = process.env): OnlinePolicyConfigFromEnv {
  const warnings: OnlinePolicyConfigWarning[] = [];

  const policy: OnlinePolicy = {
    minWindowPassRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE",
      defaultOnlinePolicy.minWindowPassRate,
      { min: 0, max: 1 },
    ),
    maxWindowHighRiskFailures: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES",
      defaultOnlinePolicy.maxWindowHighRiskFailures,
      { min: 0 },
    ),
    maxConsecutiveGateFailures: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_CONSECUTIVE_GATE_FAILURES",
      defaultOnlinePolicy.maxConsecutiveGateFailures,
      { min: 1 },
    ),
    lookbackEventCount: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_LOOKBACK_EVENT_COUNT",
      defaultOnlinePolicy.lookbackEventCount,
      { min: 1 },
    ),
    maxWindowPrimaryAttemptRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_WINDOW_PRIMARY_ATTEMPT_RATE",
      defaultOnlinePolicy.maxWindowPrimaryAttemptRate,
      { min: 0, max: 1 },
    ),
    maxWindowFallbackRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_WINDOW_FALLBACK_RATE",
      defaultOnlinePolicy.maxWindowFallbackRate,
      { min: 0, max: 1 },
    ),
    maxWindowDegradedRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_WINDOW_DEGRADED_RATE",
      defaultOnlinePolicy.maxWindowDegradedRate,
      { min: 0, max: 1 },
    ),
    maxWindowCircuitOpenRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_WINDOW_CIRCUIT_OPEN_RATE",
      defaultOnlinePolicy.maxWindowCircuitOpenRate,
      { min: 0, max: 1 },
    ),
    minReviewerComparableDecisions: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS",
      defaultOnlinePolicy.minReviewerComparableDecisions,
      { min: 1 },
    ),
    minReviewerAgreementRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE",
      defaultOnlinePolicy.minReviewerAgreementRate,
      { min: 0, max: 1 },
    ),
    minRubricScoredDecisions: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS",
      defaultOnlinePolicy.minRubricScoredDecisions,
      { min: 1 },
    ),
    maxRubricUnscoredRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE",
      defaultOnlinePolicy.maxRubricUnscoredRate,
      { min: 0, max: 1 },
    ),
    minPolicyComplianceScored: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED",
      defaultOnlinePolicy.minPolicyComplianceScored,
      { min: 1 },
    ),
    maxPolicyComplianceFailRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE",
      defaultOnlinePolicy.maxPolicyComplianceFailRate,
      { min: 0, max: 1 },
    ),
    minCalibrationWarningDecisions: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS",
      defaultOnlinePolicy.minCalibrationWarningDecisions,
      { min: 1 },
    ),
    maxCalibrationWarningNonAcceptedRate: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE",
      defaultOnlinePolicy.maxCalibrationWarningNonAcceptedRate,
      { min: 0, max: 1 },
    ),
    revalidationRateBuffer: readRate(
      env,
      warnings,
      "EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER",
      defaultOnlinePolicy.revalidationRateBuffer,
      { min: 0, max: 1 },
    ),
    revalidationCountBuffer: readCount(
      env,
      warnings,
      "EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER",
      defaultOnlinePolicy.revalidationCountBuffer,
      { min: 0 },
    ),
  };

  return { policy, warnings };
}

export function buildOnlinePolicyFromEnv(env: Env = process.env): OnlinePolicy {
  return buildOnlinePolicyConfigFromEnv(env).policy;
}
