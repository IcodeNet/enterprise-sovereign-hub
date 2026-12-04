import { sameVersionLabel } from "./schema-ids.js";

type Env = Record<string, string | undefined>;

export type BaselineCompatibilityMode = "warn" | "enforce";

export interface BaselineGatePolicyManifest {
  minPassRate: number;
  maxHighRiskFailures: number;
  minFamilyPassRate: number;
  minReviewerCalibrationAgreementRate: number;
  minReviewerCalibrationDecisions: number;
}

export interface BaselineCompatibilityManifest {
  baselineVersion: string;
  datasetVersion: string;
  rubricVersion: string;
  judgePolicyVersion: string;
  gatePolicy: BaselineGatePolicyManifest;
}

export interface BaselineCompatibilityWarning {
  envVar: string;
  value: string;
  reason: "invalid_json" | "invalid_mode" | "empty";
  fallbackValue?: string;
}

export interface BaselineCompatibilityConfig {
  mode: BaselineCompatibilityMode;
  requireVerifiedMainBaseline: boolean;
  verifiedMainBaselineVersion: string | null;
  baselineManifest: BaselineCompatibilityManifest | null;
  warnings: BaselineCompatibilityWarning[];
}

export interface BaselineCompatibilityMismatch {
  field:
    | "baselineVersion"
    | "datasetVersion"
    | "rubricVersion"
    | "judgePolicyVersion"
    | "gatePolicy.minPassRate"
    | "gatePolicy.maxHighRiskFailures"
    | "gatePolicy.minFamilyPassRate"
    | "gatePolicy.minReviewerCalibrationAgreementRate"
    | "gatePolicy.minReviewerCalibrationDecisions";
  expected: string | number;
  actual: string | number;
}

export interface BaselineCompatibilityResult {
  passed: boolean;
  mode: BaselineCompatibilityMode;
  comparable: boolean;
  requireVerifiedMainBaseline: boolean;
  verifiedMainBaselineVersion: string | null;
  mismatches: BaselineCompatibilityMismatch[];
  failures: string[];
  warnings: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBooleanEnv(raw: string | undefined): boolean {
  if (!raw) {
    return false;
  }
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function parseManifest(raw: string): BaselineCompatibilityManifest | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isObject(parsed) || !isObject(parsed.gatePolicy)) {
      return null;
    }
    const gatePolicy = parsed.gatePolicy;
    if (
      typeof parsed.baselineVersion !== "string" ||
      typeof parsed.datasetVersion !== "string" ||
      typeof parsed.rubricVersion !== "string" ||
      typeof parsed.judgePolicyVersion !== "string" ||
      typeof gatePolicy.minPassRate !== "number" ||
      typeof gatePolicy.maxHighRiskFailures !== "number" ||
      typeof gatePolicy.minFamilyPassRate !== "number" ||
      typeof gatePolicy.minReviewerCalibrationAgreementRate !== "number" ||
      typeof gatePolicy.minReviewerCalibrationDecisions !== "number"
    ) {
      return null;
    }

    return {
      baselineVersion: parsed.baselineVersion,
      datasetVersion: parsed.datasetVersion,
      rubricVersion: parsed.rubricVersion,
      judgePolicyVersion: parsed.judgePolicyVersion,
      gatePolicy: {
        minPassRate: gatePolicy.minPassRate,
        maxHighRiskFailures: gatePolicy.maxHighRiskFailures,
        minFamilyPassRate: gatePolicy.minFamilyPassRate,
        minReviewerCalibrationAgreementRate: gatePolicy.minReviewerCalibrationAgreementRate,
        minReviewerCalibrationDecisions: gatePolicy.minReviewerCalibrationDecisions,
      },
    };
  } catch {
    return null;
  }
}

export function buildBaselineCompatibilityConfigFromEnv(
  env: Env = process.env,
): BaselineCompatibilityConfig {
  const warnings: BaselineCompatibilityWarning[] = [];

  const rawMode = env.EUNOMIA_BASELINE_COMPAT_MODE;
  let mode: BaselineCompatibilityMode = "warn";
  if (rawMode !== undefined && rawMode.trim().length > 0) {
    const normalized = rawMode.trim().toLowerCase();
    if (normalized === "warn" || normalized === "enforce") {
      mode = normalized;
    } else {
      warnings.push({
        envVar: "EUNOMIA_BASELINE_COMPAT_MODE",
        value: rawMode,
        reason: "invalid_mode",
        fallbackValue: "warn",
      });
    }
  }

  const verifiedMainBaselineRaw = env.EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION;
  const verifiedMainBaselineVersion =
    verifiedMainBaselineRaw && verifiedMainBaselineRaw.trim().length > 0
      ? verifiedMainBaselineRaw.trim()
      : null;

  const baselineManifestRaw = env.EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON;
  let baselineManifest: BaselineCompatibilityManifest | null = null;
  if (baselineManifestRaw !== undefined) {
    const trimmed = baselineManifestRaw.trim();
    if (trimmed.length === 0) {
      warnings.push({
        envVar: "EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON",
        value: baselineManifestRaw,
        reason: "empty",
      });
    } else {
      baselineManifest = parseManifest(trimmed);
      if (!baselineManifest) {
        warnings.push({
          envVar: "EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON",
          value: baselineManifestRaw,
          reason: "invalid_json",
        });
      }
    }
  }

  return {
    mode,
    requireVerifiedMainBaseline: parseBooleanEnv(env.EUNOMIA_REQUIRE_VERIFIED_MAIN_BASELINE),
    verifiedMainBaselineVersion,
    baselineManifest,
    warnings,
  };
}

export function evaluateBaselineCompatibility(params: {
  currentManifest: BaselineCompatibilityManifest;
  config: BaselineCompatibilityConfig;
}): BaselineCompatibilityResult {
  const { currentManifest, config } = params;
  const failures: string[] = [];
  const warnings: string[] = [];
  const mismatches: BaselineCompatibilityMismatch[] = [];

  if (config.requireVerifiedMainBaseline) {
    if (!config.verifiedMainBaselineVersion) {
      failures.push(
        "verified main baseline is required but EUNOMIA_VERIFIED_MAIN_BASELINE_VERSION is not set",
      );
    } else if (
      !sameVersionLabel(currentManifest.baselineVersion, config.verifiedMainBaselineVersion)
    ) {
      failures.push(
        `baselineVersion ${currentManifest.baselineVersion} does not match verified main baseline ${config.verifiedMainBaselineVersion}`,
      );
    }
  }

  if (config.mode === "enforce" && config.baselineManifest === null) {
    failures.push(
      "baseline compatibility enforce mode requires EUNOMIA_BASELINE_COMPAT_MANIFEST_JSON to be set with a valid manifest",
    );
  }

  if (config.baselineManifest) {
    const baseline = config.baselineManifest;
    const check = (
      field: BaselineCompatibilityMismatch["field"],
      expected: string | number,
      actual: string | number,
    ) => {
      if (expected !== actual) {
        mismatches.push({ field, expected, actual });
      }
    };

    if (!sameVersionLabel(baseline.baselineVersion, currentManifest.baselineVersion)) {
      mismatches.push({
        field: "baselineVersion",
        expected: baseline.baselineVersion,
        actual: currentManifest.baselineVersion,
      });
    }
    check("datasetVersion", baseline.datasetVersion, currentManifest.datasetVersion);
    check("rubricVersion", baseline.rubricVersion, currentManifest.rubricVersion);
    check("judgePolicyVersion", baseline.judgePolicyVersion, currentManifest.judgePolicyVersion);
    check(
      "gatePolicy.minPassRate",
      baseline.gatePolicy.minPassRate,
      currentManifest.gatePolicy.minPassRate,
    );
    check(
      "gatePolicy.maxHighRiskFailures",
      baseline.gatePolicy.maxHighRiskFailures,
      currentManifest.gatePolicy.maxHighRiskFailures,
    );
    check(
      "gatePolicy.minFamilyPassRate",
      baseline.gatePolicy.minFamilyPassRate,
      currentManifest.gatePolicy.minFamilyPassRate,
    );
    check(
      "gatePolicy.minReviewerCalibrationAgreementRate",
      baseline.gatePolicy.minReviewerCalibrationAgreementRate,
      currentManifest.gatePolicy.minReviewerCalibrationAgreementRate,
    );
    check(
      "gatePolicy.minReviewerCalibrationDecisions",
      baseline.gatePolicy.minReviewerCalibrationDecisions,
      currentManifest.gatePolicy.minReviewerCalibrationDecisions,
    );

    if (mismatches.length > 0) {
      const message = `baseline compatibility mismatch in ${mismatches.map((item) => item.field).join(", ")}`;
      if (config.mode === "enforce") {
        failures.push(message);
      } else {
        warnings.push(message);
      }
    }
  }

  return {
    passed: failures.length === 0,
    mode: config.mode,
    comparable: config.baselineManifest !== null,
    requireVerifiedMainBaseline: config.requireVerifiedMainBaseline,
    verifiedMainBaselineVersion: config.verifiedMainBaselineVersion,
    mismatches,
    failures,
    warnings,
  };
}
