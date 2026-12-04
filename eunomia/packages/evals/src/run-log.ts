import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { EvalCase } from "./eval-cases.js";
import type { EvalSummary } from "./suite.js";
import type { ReviewerCalibrationSummary } from "./calibration.js";
import type { ExperimentMetadata } from "./experiment-metadata.js";

export interface EvalRunLogCaseResult {
  id: string;
  evalFamily: EvalCase["evalFamily"];
  riskTier: EvalCase["riskTier"];
  journeyStep: EvalCase["journeyStep"];
  expectedToolUse: EvalCase["expectedToolUse"];
  clientContextFit: EvalCase["clientContextFit"];
  passed: boolean;
  classifier: string | null;
  degradationReason: string | null;
  classifierUsage: {
    primaryConfigured: boolean;
    primaryAttempted: boolean;
    primaryAttempts: number;
    fallbackUsed: boolean;
    fallbackReason: string | null;
    circuitOpen: boolean;
  } | null;
  failures: string[];
}

export interface EvalRunLogRecord {
  schemaVersion: "eval-run-log/v7";
  runId: string;
  timestamp: string;
  suiteName: string;
  gatePassed: boolean;
  gateFailures: string[];
  policy: {
    minPassRate: number;
    maxHighRiskFailures: number;
    minFamilyPassRate: number;
    minReviewerCalibrationAgreementRate: number;
    minReviewerCalibrationDecisions: number;
  };
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    highRiskFailures: number;
    classifierDiagnostics: EvalSummary["classifierDiagnostics"];
  };
  familyPassRates: Record<EvalCase["evalFamily"], number>;
  results: EvalRunLogCaseResult[];
  paths: {
    onlineEventsPath: string;
    reviewQueuePath: string;
    reviewerDecisionsPath: string;
  };
  reviewerCalibration: ReviewerCalibrationSummary;
  experimentMetadata: ExperimentMetadata;
}

export function buildEvalRunLogRecord(params: {
  timestamp: string;
  suiteName: string;
  gatePassed: boolean;
  gateFailures: string[];
  policy: EvalRunLogRecord["policy"];
  summary: EvalSummary;
  evalCases: EvalCase[];
  familyPassRates: EvalRunLogRecord["familyPassRates"];
  onlineEventsPath: string;
  reviewQueuePath: string;
  reviewerDecisionsPath: string;
  reviewerCalibration: ReviewerCalibrationSummary;
  experimentMetadata: ExperimentMetadata;
}): EvalRunLogRecord {
  const {
    timestamp,
    suiteName,
    gatePassed,
    gateFailures,
    policy,
    summary,
    evalCases,
    familyPassRates,
    onlineEventsPath,
    reviewQueuePath,
    reviewerDecisionsPath,
    reviewerCalibration,
    experimentMetadata,
  } = params;

  const caseById = new Map(evalCases.map((evalCase) => [evalCase.id, evalCase]));
  const results: EvalRunLogCaseResult[] = summary.results
    .map((result) => {
      const evalCase = caseById.get(result.id);
      if (!evalCase) {
        return null;
      }
      return {
        id: result.id,
        evalFamily: evalCase.evalFamily,
        riskTier: evalCase.riskTier,
        journeyStep: evalCase.journeyStep,
        expectedToolUse: evalCase.expectedToolUse,
        clientContextFit: evalCase.clientContextFit,
        passed: result.passed,
        classifier: result.classifier,
        degradationReason: result.degradationReason,
        classifierUsage: result.classifierUsage,
        failures: result.failures,
      };
    })
    .filter((result): result is EvalRunLogCaseResult => result !== null);

  return {
    schemaVersion: "eval-run-log/v7",
    runId: `${suiteName}-${timestamp}`,
    timestamp,
    suiteName,
    gatePassed,
    gateFailures,
    policy,
    summary: {
      total: summary.total,
      passed: summary.passed,
      failed: summary.failed,
      passRate: summary.passRate,
      highRiskFailures: summary.highRiskFailures,
      classifierDiagnostics: summary.classifierDiagnostics,
    },
    familyPassRates,
    results,
    paths: {
      onlineEventsPath,
      reviewQueuePath,
      reviewerDecisionsPath,
    },
    reviewerCalibration,
    experimentMetadata,
  };
}

export async function appendEvalRunLog(path: string, record: EvalRunLogRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}
