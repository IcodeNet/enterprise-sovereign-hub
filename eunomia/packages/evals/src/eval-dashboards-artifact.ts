import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  writeEvalReportArtifact,
  type RunnerEvalCaseResult,
  type RunnerEvalResult,
  type SuiteManifest,
} from "@icodenet/eval-dashboards";
import type { EvalCase } from "./eval-cases.js";
import type { EvalRunLogRecord } from "./run-log.js";

function mapRiskTierToSeverity(riskTier: EvalCase["riskTier"]): RunnerEvalCaseResult["severity"] {
  switch (riskTier) {
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "critical";
  }
}

function sanitizeRunIdForFileName(runId: string): string {
  return runId.replace(/[^a-zA-Z0-9._-]/g, "-");
}

function buildSuiteManifest(runLog: EvalRunLogRecord): SuiteManifest {
  return {
    name: runLog.suiteName,
    target: "agent",
    owner: "eunomia",
    datasetSource: "synthetic",
    datasetVersion: runLog.experimentMetadata.datasetVersion,
    rubricVersion: "gate-policy-v1",
    riskArea: "tool-routing",
    graders: ["deterministic-assertions"],
    gate: {
      mode: "blocking",
      thresholds: {
        minPassRate: runLog.policy.minPassRate,
        // High-risk cases are reported as severity "critical" (mapRiskTierToSeverity).
        maxCriticalFailures: runLog.policy.maxHighRiskFailures,
      },
    },
    description: "Baseline Eunomia eval suite converted to eval-report/v1 artifacts",
  };
}

export function buildEvalDashboardsRunnerResult(
  runLog: EvalRunLogRecord,
  evalCases: EvalCase[],
): RunnerEvalResult {
  const evalCaseById = new Map(evalCases.map((evalCase) => [evalCase.id, evalCase]));

  const cases: RunnerEvalCaseResult[] = runLog.results.map((result) => {
    const evalCase = evalCaseById.get(result.id);
    const severity = result.passed
      ? "none"
      : evalCase
        ? mapRiskTierToSeverity(evalCase.riskTier)
        : "medium";

    return {
      id: result.id,
      suite: runLog.suiteName,
      kind: "agent",
      name: result.id,
      question: evalCase?.message,
      passed: result.passed,
      severity,
      category: evalCase?.incidentTaxonomy,
      reason: result.failures.length > 0 ? result.failures.join("; ") : undefined,
      metadata: {
        evalFamily: result.evalFamily,
        riskTier: result.riskTier,
        controlCategory: evalCase?.controlCategory,
        journeyStep: evalCase?.journeyStep,
        expectedToolUse: evalCase?.expectedToolUse,
        clientContextFit: evalCase?.clientContextFit,
        expectedIntent: evalCase?.expectedIntent,
        expectedToolCalled: evalCase?.expectedToolCalled,
        classifier: result.classifier,
        degradationReason: result.degradationReason,
        classifierUsage: result.classifierUsage,
      },
    };
  });

  return {
    run: {
      id: runLog.runId,
      generatedAt: runLog.timestamp,
      project: "eunomia-demo",
      team: "Northstar",
      kind: "offline-gate",
      branch: process.env.BUILD_SOURCEBRANCHNAME ?? process.env.GITHUB_REF_NAME,
      commit: process.env.BUILD_SOURCEVERSION ?? process.env.GITHUB_SHA,
      buildId: process.env.BUILD_BUILDID ?? process.env.GITHUB_RUN_ID,
      configSnapshot: {
        redacted: true,
        source: "@eunomia/evals offline-gate-runner",
        values: {
          minPassRate: runLog.policy.minPassRate,
          maxHighRiskFailures: runLog.policy.maxHighRiskFailures,
          minFamilyPassRate: runLog.policy.minFamilyPassRate,
          minReviewerCalibrationAgreementRate: runLog.policy.minReviewerCalibrationAgreementRate,
          minReviewerCalibrationDecisions: runLog.policy.minReviewerCalibrationDecisions,
        },
      },
    },
    cases,
    suiteManifests: [buildSuiteManifest(runLog)],
    metadata: {
      sourceSchemaVersion: runLog.schemaVersion,
      sourcePaths: runLog.paths,
      gatePassed: runLog.gatePassed,
      gateFailures: runLog.gateFailures,
      gateThresholds: {
        minPassRate: runLog.policy.minPassRate,
        maxHighRiskFailures: runLog.policy.maxHighRiskFailures,
        minFamilyPassRate: runLog.policy.minFamilyPassRate,
        minReviewerCalibrationAgreementRate: runLog.policy.minReviewerCalibrationAgreementRate,
        minReviewerCalibrationDecisions: runLog.policy.minReviewerCalibrationDecisions,
      },
      suiteComposition: {
        deterministicSuite: true,
        reviewerCalibrationSignalsPresent:
          runLog.reviewerCalibration.comparableDecisions > 0 ||
          runLog.reviewerCalibration.rubricSignals.decisionsWithNotes > 0,
      },
      familyPassRates: runLog.familyPassRates,
      reviewerCalibration: runLog.reviewerCalibration,
      experimentMetadata: runLog.experimentMetadata,
    },
  };
}

export async function writeEvalDashboardsArtifact(params: {
  outputDir: string;
  runLog: EvalRunLogRecord;
  evalCases: EvalCase[];
}): Promise<{ outputPath: string; runId: string }> {
  const { outputDir, runLog, evalCases } = params;
  const fileName = `${sanitizeRunIdForFileName(runLog.runId)}.json`;
  const outputPath = join(outputDir, fileName);

  await rm(outputDir, { recursive: true, force: true });
  await mkdir(dirname(outputPath), { recursive: true });
  const runnerResult = buildEvalDashboardsRunnerResult(runLog, evalCases);
  await writeEvalReportArtifact(outputPath, runnerResult);

  return {
    outputPath,
    runId: runLog.runId,
  };
}
