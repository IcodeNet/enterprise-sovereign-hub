import { readFile } from "node:fs/promises";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";
import { readReviewerDecisions } from "./review-queue.js";
import {
  CLIENT_CONTEXT_FIT_VALUES,
  EVAL_FAMILY_VALUES,
  EXPECTED_TOOL_USE_VALUES,
  JOURNEY_STEP_VALUES,
} from "./eval-cases.js";
import type { EvalRunLogRecord } from "./run-log.js";
import { failIfTrue, writeEvalCliJson } from "./cli-runtime.js";
import { detectReviewerDivergence } from "./reviewer-divergence.js";
import { isSchemaId } from "./schema-ids.js";
import { REVIEWER_OUTCOME_VALUES } from "./review-queue.js";

const staleAfterHoursDefault = 24;
const maxDivergenceCountDefault = 0;
const RISK_TIER_VALUES = ["low", "medium", "high"] as const;
const MISMATCH_KIND_VALUES = ["eval_false_positive", "eval_false_negative"] as const;
const RUBRIC_DIMENSION_VALUES = ["clarity", "groundedness", "policy_compliance"] as const;
const RUBRIC_OUTCOME_VALUES = ["pass", "fail", "flag"] as const;
const DEGRADATION_REASON_VALUES = ["primary_failed", "circuit_open"] as const;

function readNonNegativeIntegerEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  warnings: string[],
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    warnings.push(`${key} ignored: expected non-negative integer, got '${raw}'`);
    return fallback;
  }

  return parsed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function hasFiniteNumberField(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === "number" && Number.isFinite(record[key]);
}

function hasBooleanField(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === "boolean";
}

function hasStringField(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === "string";
}

function isOneOf<T extends readonly string[]>(value: unknown, options: T): value is T[number] {
  return typeof value === "string" && options.includes(value as T[number]);
}

function isClassifierDiagnostics(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  return (
    hasFiniteNumberField(value, "evaluated") &&
    hasFiniteNumberField(value, "primaryAttempted") &&
    hasFiniteNumberField(value, "fallbackUsed") &&
    hasFiniteNumberField(value, "degraded") &&
    hasFiniteNumberField(value, "circuitOpen")
  );
}

function isCalibrationBucket(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  return (
    hasFiniteNumberField(value, "comparableDecisions") &&
    hasFiniteNumberField(value, "agreementCount") &&
    hasFiniteNumberField(value, "disagreementCount") &&
    hasFiniteNumberField(value, "agreementRate")
  );
}

function isRubricSignals(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  if (
    !hasFiniteNumberField(value, "decisionsWithNotes") ||
    !hasFiniteNumberField(value, "scoredDecisions") ||
    !hasFiniteNumberField(value, "unscoredDecisions") ||
    !isObject(value.byDimension)
  ) {
    return false;
  }

  const byDimension = value.byDimension;

  return RUBRIC_DIMENSION_VALUES.every((dimension) => {
    const dimensionValue = byDimension[dimension];
    if (!isObject(dimensionValue)) {
      return false;
    }
    return RUBRIC_OUTCOME_VALUES.every((outcome) => hasFiniteNumberField(dimensionValue, outcome));
  });
}

function isReviewerCalibrationSummary(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }

  if (
    !hasFiniteNumberField(value, "comparableDecisions") ||
    !hasFiniteNumberField(value, "agreementCount") ||
    !hasFiniteNumberField(value, "disagreementCount") ||
    !hasFiniteNumberField(value, "agreementRate") ||
    !Array.isArray(value.disagreements) ||
    !isObject(value.byEvalFamily) ||
    !isObject(value.byRiskTier) ||
    !isObject(value.mismatchKinds) ||
    !isRubricSignals(value.rubricSignals)
  ) {
    return false;
  }

  const disagreementsAreValid = value.disagreements.every((disagreement) => {
    if (!isObject(disagreement)) {
      return false;
    }
    return (
      hasStringField(disagreement, "evalCaseId") &&
      isOneOf(disagreement.evalFamily, EVAL_FAMILY_VALUES) &&
      isOneOf(disagreement.riskTier, RISK_TIER_VALUES) &&
      hasBooleanField(disagreement, "evalPassed") &&
      isOneOf(disagreement.reviewerOutcome, REVIEWER_OUTCOME_VALUES) &&
      isOneOf(disagreement.mismatchKind, MISMATCH_KIND_VALUES)
    );
  });

  if (!disagreementsAreValid) {
    return false;
  }

  const byEvalFamily = value.byEvalFamily;
  const byRiskTier = value.byRiskTier;
  const mismatchKinds = value.mismatchKinds;

  return (
    EVAL_FAMILY_VALUES.every((family) => isCalibrationBucket(byEvalFamily[family])) &&
    RISK_TIER_VALUES.every((tier) => isCalibrationBucket(byRiskTier[tier])) &&
    MISMATCH_KIND_VALUES.every((kind) => hasFiniteNumberField(mismatchKinds, kind))
  );
}

function isExperimentMetadata(value: unknown): boolean {
  if (!isObject(value)) {
    return false;
  }
  return (
    hasStringField(value, "experimentId") &&
    hasStringField(value, "baselineVersion") &&
    hasStringField(value, "candidateVersion") &&
    hasStringField(value, "datasetVersion")
  );
}

function isValidClassifierUsage(value: unknown): boolean {
  if (value === null) {
    return true;
  }
  if (!isObject(value)) {
    return false;
  }
  return (
    hasBooleanField(value, "primaryConfigured") &&
    hasBooleanField(value, "primaryAttempted") &&
    typeof value.primaryAttempts === "number" &&
    Number.isInteger(value.primaryAttempts) &&
    hasBooleanField(value, "fallbackUsed") &&
    (value.fallbackReason === null || typeof value.fallbackReason === "string") &&
    hasBooleanField(value, "circuitOpen")
  );
}

function parseRunLogLine(line: string): EvalRunLogRecord | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!isObject(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (!isSchemaId(record.schemaVersion, "eval-run-log/v7")) {
      return null;
    }
    if (typeof record.runId !== "string") {
      return null;
    }
    if (typeof record.timestamp !== "string" || Number.isNaN(Date.parse(record.timestamp))) {
      return null;
    }
    if (typeof record.suiteName !== "string") {
      return null;
    }
    if (!hasBooleanField(record, "gatePassed")) {
      return null;
    }
    if (!isStringArray(record.gateFailures)) {
      return null;
    }

    if (!isObject(record.policy)) {
      return null;
    }
    const policy = record.policy;
    if (
      !hasFiniteNumberField(policy, "minPassRate") ||
      !hasFiniteNumberField(policy, "maxHighRiskFailures") ||
      !hasFiniteNumberField(policy, "minFamilyPassRate") ||
      !hasFiniteNumberField(policy, "minReviewerCalibrationAgreementRate") ||
      !hasFiniteNumberField(policy, "minReviewerCalibrationDecisions")
    ) {
      return null;
    }

    if (!isObject(record.summary)) {
      return null;
    }
    const summary = record.summary;
    if (
      !hasFiniteNumberField(summary, "total") ||
      !hasFiniteNumberField(summary, "passed") ||
      !hasFiniteNumberField(summary, "failed") ||
      !hasFiniteNumberField(summary, "passRate") ||
      !hasFiniteNumberField(summary, "highRiskFailures") ||
      !isClassifierDiagnostics(summary.classifierDiagnostics)
    ) {
      return null;
    }

    if (!isObject(record.familyPassRates)) {
      return null;
    }
    if (
      !hasFiniteNumberField(record.familyPassRates, "retrieval") ||
      !hasFiniteNumberField(record.familyPassRates, "answer") ||
      !hasFiniteNumberField(record.familyPassRates, "tool-use") ||
      !hasFiniteNumberField(record.familyPassRates, "trace")
    ) {
      return null;
    }

    if (!Array.isArray(record.results)) {
      return null;
    }
    const resultsAreValid = record.results.every((result) => {
      if (!isObject(result)) {
        return false;
      }
      return (
        typeof result.id === "string" &&
        isOneOf(result.evalFamily, EVAL_FAMILY_VALUES) &&
        isOneOf(result.riskTier, RISK_TIER_VALUES) &&
        isOneOf(result.journeyStep, JOURNEY_STEP_VALUES) &&
        isOneOf(result.expectedToolUse, EXPECTED_TOOL_USE_VALUES) &&
        isOneOf(result.clientContextFit, CLIENT_CONTEXT_FIT_VALUES) &&
        hasBooleanField(result, "passed") &&
        (result.classifier === null || typeof result.classifier === "string") &&
        (result.degradationReason === null ||
          isOneOf(result.degradationReason, DEGRADATION_REASON_VALUES)) &&
        isValidClassifierUsage(result.classifierUsage) &&
        isStringArray(result.failures)
      );
    });
    if (!resultsAreValid) {
      return null;
    }

    if (!isObject(record.paths)) {
      return null;
    }
    if (
      typeof record.paths.onlineEventsPath !== "string" ||
      typeof record.paths.reviewQueuePath !== "string" ||
      typeof record.paths.reviewerDecisionsPath !== "string"
    ) {
      return null;
    }

    if (!isReviewerCalibrationSummary(record.reviewerCalibration)) {
      return null;
    }
    if (!isExperimentMetadata(record.experimentMetadata)) {
      return null;
    }
    return record as unknown as EvalRunLogRecord;
  } catch {
    return null;
  }
}

async function readLatestRunLogRecord(path: string): Promise<EvalRunLogRecord | null> {
  try {
    const content = await readFile(path, "utf8");
    const lines = content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const lastLine = lines.at(-1);
    if (!lastLine) {
      return null;
    }
    return parseRunLogLine(lastLine);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

const runConfig = buildEvalRunConfigFromEnv(process.env);
const envWarnings: string[] = [];
const staleAfterHours = readNonNegativeIntegerEnv(
  process.env,
  "EUNOMIA_DIVERGENCE_STALE_AFTER_HOURS",
  staleAfterHoursDefault,
  envWarnings,
);
const maxDivergenceCount = readNonNegativeIntegerEnv(
  process.env,
  "EUNOMIA_MAX_DIVERGENCE_COUNT",
  maxDivergenceCountDefault,
  envWarnings,
);

if (runConfig.warnings.length + envWarnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${runConfig.warnings.length + envWarnings.length} divergence config warning(s); fallback values were used`,
  );
}

const runLogRecord = await readLatestRunLogRecord(runConfig.runLogPath);
if (!runLogRecord) {
  writeEvalCliJson({
    gatePassed: false,
    reason: "no valid eval run-log record available",
    runConfigWarnings: runConfig.warnings,
    divergenceConfigWarnings: envWarnings,
    runLogPath: runConfig.runLogPath,
    reviewerDecisionsPath: runConfig.reviewerDecisionsPath,
  });
  process.exit(1);
}

const reviewerDecisions = await readReviewerDecisions(runConfig.reviewerDecisionsPath);
const summary = detectReviewerDivergence({
  runLogRecord,
  reviewerDecisions,
  nowIso: new Date().toISOString(),
  staleAfterHours,
});

const gateFailures: string[] = [];
if (summary.divergenceCount > maxDivergenceCount) {
  gateFailures.push(
    `divergence count ${summary.divergenceCount} exceeded max ${maxDivergenceCount}`,
  );
}
if (summary.unsupportedMissingAutomatedResultCount > 0) {
  gateFailures.push(
    `unsupported reviewer decisions missing automated result: ${summary.unsupportedMissingAutomatedResultCount}`,
  );
}
if (summary.staleUnscoreableCount > 0) {
  gateFailures.push(`stale unscoreable pending reviewer items: ${summary.staleUnscoreableCount}`);
}

const gatePassed = gateFailures.length === 0;

writeEvalCliJson({
  gatePassed,
  gateFailures,
  runConfigWarnings: runConfig.warnings,
  divergenceConfigWarnings: envWarnings,
  config: {
    staleAfterHours,
    maxDivergenceCount,
  },
  sources: {
    runLogPath: runConfig.runLogPath,
    runId: runLogRecord.runId,
    reviewerDecisionsPath: runConfig.reviewerDecisionsPath,
  },
  summary,
});

failIfTrue(!gatePassed);
