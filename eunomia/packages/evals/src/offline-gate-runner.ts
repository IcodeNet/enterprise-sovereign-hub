import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  baselineEvalCases,
  CONTROL_CATEGORY_VALUES,
  CRITICAL_EVAL_CASE_IDS,
  INCIDENT_TAXONOMY_VALUES,
} from "./eval-cases.js";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";
import { readReviewerDecisions, summarizeReviewerFeedback } from "./review-queue.js";
import { summarizeReviewerCalibration } from "./calibration.js";
import { buildGatePolicyConfigFromEnv } from "./gate-policy-config.js";
import { buildFamilyPassRates, evaluateGateFailures, type GatePolicy } from "./gate-policy.js";
import { appendEvalRunLog, buildEvalRunLogRecord } from "./run-log.js";
import { writeEvalDashboardsArtifact } from "./eval-dashboards-artifact.js";
import { buildScoreConfigContract } from "./score-config.js";
import { buildOnlinePolicyFromEnv } from "./online-policy.js";
import { buildExperimentMetadataConfigFromEnv } from "./experiment-metadata.js";
import {
  buildBaselineCompatibilityConfigFromEnv,
  evaluateBaselineCompatibility,
} from "./baseline-compatibility.js";
import { runEvalSuite } from "./suite.js";
import type {
  FamilyPassRates,
  OnlineEvalEvent,
  ScoreAnalyticsSnapshot,
} from "./online-drift-evaluator.js";
import { failIfTrue, writeEvalCliJson } from "./cli-runtime.js";

function buildScoreAnalyticsSnapshot(summary: {
  results: Array<{
    id: string;
    passed: boolean;
    outcome?: "pass" | "eval_failure" | "infra_error";
  }>;
}): ScoreAnalyticsSnapshot {
  const byIncidentTaxonomy = Object.fromEntries(
    INCIDENT_TAXONOMY_VALUES.map((value) => [value, { totalCases: 0, failedCases: 0 }]),
  ) as ScoreAnalyticsSnapshot["byIncidentTaxonomy"];

  const byControlCategory = Object.fromEntries(
    CONTROL_CATEGORY_VALUES.map((value) => [value, { totalCases: 0, failedCases: 0 }]),
  ) as ScoreAnalyticsSnapshot["byControlCategory"];

  const casesById = new Map(baselineEvalCases.map((testCase) => [testCase.id, testCase]));
  for (const result of summary.results) {
    if (result.outcome === "infra_error") {
      continue;
    }
    const testCase = casesById.get(result.id);
    if (!testCase) {
      continue;
    }

    const incidentBucket = byIncidentTaxonomy[testCase.incidentTaxonomy];
    incidentBucket.totalCases += 1;
    if (!result.passed) {
      incidentBucket.failedCases += 1;
    }

    const controlBucket = byControlCategory[testCase.controlCategory];
    controlBucket.totalCases += 1;
    if (!result.passed) {
      controlBucket.failedCases += 1;
    }
  }

  return {
    schemaVersion: "score-analytics/v1",
    byIncidentTaxonomy,
    byControlCategory,
  };
}

const gatePolicyConfig = buildGatePolicyConfigFromEnv(process.env);
const policy: GatePolicy = gatePolicyConfig.policy;
const runConfig = buildEvalRunConfigFromEnv(process.env);
const experimentMetadataConfig = buildExperimentMetadataConfigFromEnv(process.env);
const baselineCompatibilityConfig = buildBaselineCompatibilityConfigFromEnv(process.env);
const experimentMetadata = experimentMetadataConfig.metadata;
if (gatePolicyConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${gatePolicyConfig.warnings.length} gate policy env override(s) were invalid and fell back to defaults`,
  );
}

if (runConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${runConfig.warnings.length} eval run env override(s) were invalid or deprecated and fallback values were used`,
  );
}

if (experimentMetadataConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${experimentMetadataConfig.warnings.length} experiment metadata env override(s) were invalid and fallback values were used`,
  );
}

if (baselineCompatibilityConfig.warnings.length > 0) {
  console.warn(
    `[eunomia-evals] ${baselineCompatibilityConfig.warnings.length} baseline compatibility env override(s) were invalid and fallback values were used`,
  );
}

const summary = await runEvalSuite(baselineEvalCases);
const infraErrorCount =
  summary.infraErrorCount ??
  summary.results.filter((result) => result.outcome === "infra_error").length;
const measuredTotal = summary.measuredTotal ?? summary.total;
const attemptedTotal = summary.attemptedTotal ?? summary.results.length;
const incompleteRun = summary.incompleteRun ?? infraErrorCount > 0;
const measuredResults = summary.results.filter((result) => result.outcome !== "infra_error");
const measuredSummary = {
  ...summary,
  results: measuredResults,
};
const familyPassRates: FamilyPassRates = buildFamilyPassRates(summary);

const nowIso = new Date().toISOString();

const reviewerDecisionsPath = runConfig.reviewerDecisionsPath;
const reviewerDecisions = await readReviewerDecisions(reviewerDecisionsPath);
const reviewerFeedbackSummary = summarizeReviewerFeedback(reviewerDecisions);
const reviewerCalibration = summarizeReviewerCalibration(
  summary,
  reviewerDecisions,
  baselineEvalCases,
);
const gateFailures = evaluateGateFailures(
  summary,
  familyPassRates,
  reviewerCalibration,
  policy,
  CRITICAL_EVAL_CASE_IDS,
);
const baselineCompatibility = evaluateBaselineCompatibility({
  currentManifest: {
    baselineVersion: experimentMetadata.baselineVersion,
    datasetVersion: experimentMetadata.datasetVersion,
    rubricVersion: "gate-policy-v1",
    judgePolicyVersion: "deterministic-assertions-v1",
    gatePolicy: {
      minPassRate: policy.minPassRate,
      maxHighRiskFailures: policy.maxHighRiskFailures,
      minFamilyPassRate: policy.minFamilyPassRate,
      minReviewerCalibrationAgreementRate: policy.minReviewerCalibrationAgreementRate,
      minReviewerCalibrationDecisions: policy.minReviewerCalibrationDecisions,
    },
  },
  config: baselineCompatibilityConfig,
});
gateFailures.push(...baselineCompatibility.failures);

const gatePassed = gateFailures.length === 0;
const persistedGatePassed = !incompleteRun && gatePassed;
const scoreConfig = buildScoreConfigContract(policy, buildOnlinePolicyFromEnv(process.env));
const criticalCaseIdSet = new Set<string>(CRITICAL_EVAL_CASE_IDS);
const failedCriticalCaseIds = measuredResults
  .filter((result) => criticalCaseIdSet.has(result.id))
  .filter((result) => !result.passed)
  .map((result) => result.id);
const presentCriticalCaseIds = new Set(
  summary.results.filter((result) => criticalCaseIdSet.has(result.id)).map((result) => result.id),
);
const missingCriticalCaseIds = CRITICAL_EVAL_CASE_IDS.filter(
  (caseId) => !presentCriticalCaseIds.has(caseId),
);
const policyComplianceOutcomeCounts =
  reviewerCalibration.rubricSignals.byDimension.policy_compliance;
const policyComplianceScored =
  policyComplianceOutcomeCounts.pass +
  policyComplianceOutcomeCounts.fail +
  policyComplianceOutcomeCounts.flag;
const nonAcceptedReviewerDecisions =
  reviewerFeedbackSummary.outcomeCounts.corrected +
  reviewerFeedbackSummary.outcomeCounts.rejected +
  reviewerFeedbackSummary.outcomeCounts["escalate-to-human"];
const scoreAnalytics = buildScoreAnalyticsSnapshot(measuredSummary);

const onlineEvent: OnlineEvalEvent = {
  timestamp: nowIso,
  gatePassed: persistedGatePassed,
  passRate: summary.passRate,
  highRiskFailures: summary.highRiskFailures,
  familyPassRates,
  gateFailures,
  classifierSignals: summary.classifierDiagnostics,
  reviewerCalibrationSignals: {
    comparableDecisions: reviewerCalibration.comparableDecisions,
    agreementRate: reviewerCalibration.agreementRate,
    totalDecisions: reviewerFeedbackSummary.totalDecisions,
    nonAcceptedDecisions: nonAcceptedReviewerDecisions,
    rubricScoredDecisions: reviewerCalibration.rubricSignals.scoredDecisions,
    rubricUnscoredRate:
      reviewerCalibration.rubricSignals.decisionsWithNotes === 0
        ? 0
        : reviewerCalibration.rubricSignals.unscoredDecisions /
          reviewerCalibration.rubricSignals.decisionsWithNotes,
    policyComplianceScored,
    policyComplianceFailRate:
      policyComplianceScored === 0
        ? 0
        : policyComplianceOutcomeCounts.fail / policyComplianceScored,
  },
  scoreAnalytics,
};

const onlineEventsPath = runConfig.onlineEventsPath;
await mkdir(dirname(onlineEventsPath), { recursive: true });
await appendFile(onlineEventsPath, `${JSON.stringify(onlineEvent)}\n`, "utf8");

const reviewQueuePath = runConfig.reviewQueuePath;

const runLogPath = runConfig.runLogPath;
const runLogRecord = buildEvalRunLogRecord({
  timestamp: nowIso,
  suiteName: "baseline",
  gatePassed: persistedGatePassed,
  gateFailures,
  policy,
  summary: measuredSummary,
  evalCases: baselineEvalCases,
  familyPassRates,
  onlineEventsPath,
  reviewQueuePath,
  reviewerDecisionsPath,
  reviewerCalibration,
  experimentMetadata,
});
await appendEvalRunLog(runLogPath, runLogRecord);

let evalDashboardsArtifact: { outputPath: string; runId: string } | null = null;
let evalDashboardsArtifactWarning: string | null = null;
try {
  evalDashboardsArtifact = await writeEvalDashboardsArtifact({
    outputDir: runConfig.evalDashboardsArtifactDir,
    runLog: runLogRecord,
    evalCases: baselineEvalCases,
  });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  evalDashboardsArtifactWarning =
    "eval-dashboards artifact write failed; offline gate result remains authoritative";
  console.warn(`[eunomia-evals] ${evalDashboardsArtifactWarning}: ${message}`);
}

writeEvalCliJson({
  summary,
  policy,
  scoreConfig,
  experimentMetadata,
  gatePolicyConfigWarnings: gatePolicyConfig.warnings,
  runConfigWarnings: runConfig.warnings,
  experimentMetadataWarnings: experimentMetadataConfig.warnings,
  baselineCompatibilityConfigWarnings: baselineCompatibilityConfig.warnings,
  baselineCompatibility,
  gatePassed: persistedGatePassed,
  runStatus: {
    attemptedTotal,
    measuredTotal,
    infraErrorCount,
    incompleteRun,
  },
  gateFailures,
  criticalCases: {
    ids: [...CRITICAL_EVAL_CASE_IDS],
    failedIds: failedCriticalCaseIds,
    missingIds: missingCriticalCaseIds,
  },
  familyPassRates,
  onlineEvent,
  onlineEventsPath,
  reviewQueue: {
    queuePath: reviewQueuePath,
    createdItems: null,
    status: "deferred_to_route_review_queues",
  },
  reviewerFeedback: {
    decisionsPath: reviewerDecisionsPath,
    ...reviewerFeedbackSummary,
  },
  reviewerCalibration,
  runLog: {
    path: runLogPath,
    schemaVersion: runLogRecord.schemaVersion,
  },
  evalDashboardsArtifact,
  evalDashboardsArtifactWarning,
});

if (incompleteRun) {
  console.error(
    `${infraErrorCount} eval case(s) were not measured due to infrastructure errors. Exiting 4 (incomplete run).`,
  );
  process.exit(4);
}

failIfTrue(!gatePassed);
