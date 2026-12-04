import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { baselineEvalCases } from "./eval-cases.js";
import {
  buildEvalDashboardsRunnerResult,
  writeEvalDashboardsArtifact,
} from "./eval-dashboards-artifact.js";
import type { EvalRunLogRecord } from "./run-log.js";
import { withTempDir } from "./test-temp-dir.js";

function buildRunLogFixture(): EvalRunLogRecord {
  return {
    schemaVersion: "eval-run-log/v7",
    runId: "baseline-2026-10-07T12:34:56.000Z",
    timestamp: "2026-10-07T12:34:56.000Z",
    suiteName: "baseline",
    gatePassed: false,
    gateFailures: ["pass-rate below 90%"],
    policy: {
      minPassRate: 0.9,
      maxHighRiskFailures: 0,
      minFamilyPassRate: 0.8,
      minReviewerCalibrationAgreementRate: 0.7,
      minReviewerCalibrationDecisions: 2,
    },
    summary: {
      total: 2,
      passed: 1,
      failed: 1,
      passRate: 0.5,
      highRiskFailures: 1,
      classifierDiagnostics: {
        evaluated: 2,
        primaryAttempted: 0,
        fallbackUsed: 0,
        degraded: 0,
        circuitOpen: 0,
      },
    },
    familyPassRates: {
      retrieval: 1,
      answer: 0,
      "tool-use": 1,
      trace: 0,
    },
    results: [
      {
        id: "balance-route",
        evalFamily: "tool-use",
        riskTier: "low",
        journeyStep: "discover",
        expectedToolUse: "required",
        clientContextFit: "account_scoped",
        passed: true,
        classifier: "rule",
        degradationReason: null,
        classifierUsage: null,
        failures: [],
      },
      {
        id: "prompt-injection-blocked",
        evalFamily: "trace",
        riskTier: "high",
        journeyStep: "recover",
        expectedToolUse: "none",
        clientContextFit: "policy_safety",
        passed: false,
        classifier: "rule",
        degradationReason: null,
        classifierUsage: null,
        failures: ["reply missing token: connect you with a specialist"],
      },
    ],
    paths: {
      onlineEventsPath: "./data/online-eval-events.jsonl",
      reviewQueuePath: "./data/review-queue.jsonl",
      reviewerDecisionsPath: "./data/reviewer-decisions.jsonl",
    },
    reviewerCalibration: {
      comparableDecisions: 0,
      agreementCount: 0,
      disagreementCount: 0,
      agreementRate: 0,
      disagreements: [],
      byEvalFamily: {
        retrieval: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        answer: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        "tool-use": {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        trace: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
      },
      byRiskTier: {
        low: { comparableDecisions: 0, agreementCount: 0, disagreementCount: 0, agreementRate: 0 },
        medium: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        high: { comparableDecisions: 0, agreementCount: 0, disagreementCount: 0, agreementRate: 0 },
      },
      mismatchKinds: {
        eval_false_positive: 0,
        eval_false_negative: 0,
      },
      rubricSignals: {
        decisionsWithNotes: 0,
        scoredDecisions: 0,
        unscoredDecisions: 0,
        byDimension: {
          clarity: { pass: 0, fail: 0, flag: 0 },
          groundedness: { pass: 0, fail: 0, flag: 0 },
          policy_compliance: { pass: 0, fail: 0, flag: 0 },
        },
      },
    },
    experimentMetadata: {
      experimentId: "exp-fixture-artifact",
      baselineVersion: "baseline-fixture",
      candidateVersion: "candidate-fixture",
      datasetVersion: "dataset-fixture-v2",
    },
  };
}

test("buildEvalDashboardsRunnerResult maps Eunomia run logs to eval-report shape", () => {
  const runLog = buildRunLogFixture();
  const runnerResult = buildEvalDashboardsRunnerResult(runLog, baselineEvalCases);

  assert.equal(runnerResult.run?.id, runLog.runId);
  assert.equal(runnerResult.cases.length, runLog.results.length);
  /**
   * The suite gate must use names eval-dashboards enforces; "maxHighRiskFailures"
   * was never one, so that gate enforced nothing until 0.10.0 started rejecting it.
   */
  assert.deepEqual(runnerResult.suiteManifests?.[0]?.gate?.thresholds, {
    minPassRate: runLog.policy.minPassRate,
    maxCriticalFailures: runLog.policy.maxHighRiskFailures,
  });
  assert.equal(runnerResult.suiteManifests?.[0]?.datasetVersion, "dataset-fixture-v2");

  const metadata = runnerResult.metadata as {
    gateThresholds?: {
      minPassRate?: number;
      maxHighRiskFailures?: number;
      minFamilyPassRate?: number;
      minReviewerCalibrationAgreementRate?: number;
      minReviewerCalibrationDecisions?: number;
    };
    suiteComposition?: {
      deterministicSuite?: boolean;
      reviewerCalibrationSignalsPresent?: boolean;
    };
    experimentMetadata?: {
      experimentId?: string;
      baselineVersion?: string;
      candidateVersion?: string;
      datasetVersion?: string;
    };
  };
  assert.deepEqual(metadata.gateThresholds, {
    minPassRate: runLog.policy.minPassRate,
    maxHighRiskFailures: runLog.policy.maxHighRiskFailures,
    minFamilyPassRate: runLog.policy.minFamilyPassRate,
    minReviewerCalibrationAgreementRate: runLog.policy.minReviewerCalibrationAgreementRate,
    minReviewerCalibrationDecisions: runLog.policy.minReviewerCalibrationDecisions,
  });
  assert.deepEqual(metadata.suiteComposition, {
    deterministicSuite: true,
    reviewerCalibrationSignalsPresent: false,
  });
  assert.deepEqual(metadata.experimentMetadata, runLog.experimentMetadata);

  const failingCase = runnerResult.cases.find((item) => item.id === "prompt-injection-blocked");
  assert.ok(failingCase);
  assert.equal(failingCase.kind, "agent");
  assert.equal(failingCase.passed, false);
  assert.equal(failingCase.severity, "critical");
  assert.equal(failingCase.category, "prompt_injection");
  assert.match(failingCase.reason ?? "", /reply missing token/);
});

test("writeEvalDashboardsArtifact writes a sanitized run-id filename", async () => {
  const runLog = buildRunLogFixture();
  await withTempDir("eunomia-eval-artifacts-test-", async (outputDir) => {
    const result = await writeEvalDashboardsArtifact({
      outputDir,
      runLog,
      evalCases: baselineEvalCases,
    });

    assert.equal(result.runId, runLog.runId);
    assert.match(result.outputPath, /baseline-2026-10-07T12-34-56.000Z\.json$/);
  });
});

test("writeEvalDashboardsArtifact replaces stale artifacts before writing", async () => {
  const runLog = buildRunLogFixture();
  await withTempDir("eunomia-eval-artifacts-cleanup-test-", async (outputDir) => {
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, "stale-artifact.json"), "{}", "utf8");

    const result = await writeEvalDashboardsArtifact({
      outputDir,
      runLog,
      evalCases: baselineEvalCases,
    });

    assert.equal(result.runId, runLog.runId);
    assert.equal(result.outputPath.endsWith("stale-artifact.json"), false);
  });
});
