import type { PolicyAuditSloPolicy } from "./policy-audit-slo.js";

type Env = Record<string, string | undefined>;

type PolicyAuditConfigWarningReason = "not_numeric" | "below_min" | "not_boolean";

export interface PolicyAuditSloPolicyConfigWarning {
  envVar: string;
  value: string;
  reason: PolicyAuditConfigWarningReason;
  fallbackValue: number | boolean;
}

export interface PolicyAuditSloPolicyConfigFromEnv {
  policy: PolicyAuditSloPolicy;
  warnings: PolicyAuditSloPolicyConfigWarning[];
}

const defaultPolicyAuditSloPolicy: PolicyAuditSloPolicy = {
  maxIssues: 0,
  requireFile: false,
  enforced: false,
};

function readNonNegativeNumber(
  env: Env,
  warnings: PolicyAuditSloPolicyConfigWarning[],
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
      reason: "not_numeric",
      fallbackValue,
    });
    return fallbackValue;
  }

  if (parsed < 0) {
    warnings.push({
      envVar,
      value: rawValue,
      reason: "below_min",
      fallbackValue,
    });
    return fallbackValue;
  }

  return parsed;
}

function readBoolean(
  env: Env,
  warnings: PolicyAuditSloPolicyConfigWarning[],
  envVar: string,
  fallbackValue: boolean,
): boolean {
  const rawValue = env[envVar];
  if (rawValue === undefined) {
    return fallbackValue;
  }

  if (rawValue === "true") {
    return true;
  }

  if (rawValue === "false") {
    return false;
  }

  warnings.push({
    envVar,
    value: rawValue,
    reason: "not_boolean",
    fallbackValue,
  });
  return fallbackValue;
}

export function buildPolicyAuditSloPolicyConfigFromEnv(
  env: Env = process.env,
): PolicyAuditSloPolicyConfigFromEnv {
  const warnings: PolicyAuditSloPolicyConfigWarning[] = [];

  return {
    policy: {
      maxIssues: readNonNegativeNumber(
        env,
        warnings,
        "EUNOMIA_POLICY_AUDIT_MAX_ISSUES",
        defaultPolicyAuditSloPolicy.maxIssues,
      ),
      requireFile: readBoolean(
        env,
        warnings,
        "EUNOMIA_POLICY_AUDIT_REQUIRE_FILE",
        defaultPolicyAuditSloPolicy.requireFile,
      ),
      enforced: readBoolean(
        env,
        warnings,
        "EUNOMIA_POLICY_AUDIT_SLO_ENFORCED",
        defaultPolicyAuditSloPolicy.enforced,
      ),
    },
    warnings,
  };
}
