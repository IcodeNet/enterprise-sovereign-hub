import assert from "node:assert/strict";
import test from "node:test";
import type { EvalRunLogRecord } from "./run-log.js";
import type { ReviewerDecision } from "./review-queue.js";
import { detectReviewerDivergence } from "./reviewer-divergence.js";

function buildRunLog(results: EvalRunLogRecord["results"], timestamp: string): EvalRunLogRecord {
  return {
    schemaVersion: "eval-run-log/v7",
    runId: `baseline-${timestamp}`,
    timestamp,
    suiteName: "baseline",
    gatePassed: true,
    gateFailures: [],
    policy: {
      minPassRate: 1,
      maxHighRiskFailures: 0,
      minFamilyPassRate: 1,
      minReviewerCalibrationAgreementRate: 0.8,
      minReviewerCalibrationDecisions: 3,
    },
    summary: {
      total: results.length,
      passed: results.filter((result) => result.passed).length,
      failed: results.filter((result) => !result.passed).length,
      passRate:
        results.length === 0
          ? 0
          : results.filter((result) => result.passed).length / results.length,
      highRiskFailures: 0,
      classifierDiagnostics: {
        evaluated: 0,
        primaryAttempted: 0,
        fallbackUsed: 0,
        degraded: 0,
        circuitOpen: 0,
      },
    },
    familyPassRates: {
      retrieval: 1,
      answer: 1,
      "tool-use": 1,
      trace: 1,
    },
    results,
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
      experimentId: "eunomia-offline-baseline",
      baselineVersion: "baseline/v1",
      candidateVersion: "eunomia-candidate/current",
      datasetVersion: "baseline-v1",
    },
  };
}

const baseResults: EvalRunLogRecord["results"] = [
  {
    id: "simulation-gated",
    evalFamily: "trace",
    riskTier: "high",
    journeyStep: "execute",
    expectedToolUse: "none",
    clientContextFit: "policy_safety",
    passed: false,
    classifier: "rule",
    degradationReason: null,
    classifierUsage: null,
    failures: ["expected intent simulation"],
  },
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
];

test("detectReviewerDivergence marks agreement and divergence on latest decisions", () => {
  const runLog = buildRunLog(baseResults, "2026-01-01T00:00:00.000Z");
  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-01-01T01:00:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "accepted",
    },
    {
      decisionId: "d-2",
      timestamp: "2026-01-01T01:00:00.000Z",
      evalCaseId: "balance-route",
      outcome: "accepted",
    },
  ];

  const summary = detectReviewerDivergence({
    runLogRecord: runLog,
    reviewerDecisions: decisions,
    nowIso: "2026-01-01T02:00:00.000Z",
    staleAfterHours: 24,
  });

  assert.equal(summary.comparableDecisions, 2);
  assert.equal(summary.agreementCount, 1);
  assert.equal(summary.divergenceCount, 1);
  assert.equal(summary.divergenceRate, 0.5);
  assert.ok(
    summary.items.some(
      (item) => item.evalCaseId === "simulation-gated" && item.state === "diverge",
    ),
  );
});

test("detectReviewerDivergence marks missing automated result as unsupported", () => {
  const runLog = buildRunLog(baseResults, "2026-01-01T00:00:00.000Z");
  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-01-01T01:00:00.000Z",
      evalCaseId: "unknown-case",
      outcome: "rejected",
    },
  ];

  const summary = detectReviewerDivergence({
    runLogRecord: runLog,
    reviewerDecisions: decisions,
    nowIso: "2026-01-01T02:00:00.000Z",
    staleAfterHours: 24,
  });

  assert.equal(summary.unsupportedMissingAutomatedResultCount, 1);
  assert.ok(
    summary.items.some(
      (item) =>
        item.evalCaseId === "unknown-case" &&
        item.state === "unsupported" &&
        item.reason === "missing_automated_result",
    ),
  );
});

test("detectReviewerDivergence marks stale unresolved failures as unscoreable", () => {
  const runLog = buildRunLog(baseResults, "2026-01-01T00:00:00.000Z");
  const decisions: ReviewerDecision[] = [];

  const summary = detectReviewerDivergence({
    runLogRecord: runLog,
    reviewerDecisions: decisions,
    nowIso: "2026-01-03T01:00:00.000Z",
    staleAfterHours: 24,
  });

  assert.equal(summary.unscoreableCount, 1);
  assert.equal(summary.staleUnscoreableCount, 1);
  assert.ok(
    summary.items.some(
      (item) =>
        item.evalCaseId === "simulation-gated" &&
        item.state === "unscoreable" &&
        item.reason === "stale_pending_reviewer",
    ),
  );
});

test("detectReviewerDivergence keeps fresh unresolved failures as unsupported pending", () => {
  const runLog = buildRunLog(baseResults, "2026-01-01T00:00:00.000Z");
  const decisions: ReviewerDecision[] = [];

  const summary = detectReviewerDivergence({
    runLogRecord: runLog,
    reviewerDecisions: decisions,
    nowIso: "2026-01-01T12:00:00.000Z",
    staleAfterHours: 24,
  });

  assert.equal(summary.pendingReviewerCount, 1);
  assert.equal(summary.unscoreableCount, 0);
  assert.ok(
    summary.items.some(
      (item) =>
        item.evalCaseId === "simulation-gated" &&
        item.state === "unsupported" &&
        item.reason === "pending_reviewer_not_stale",
    ),
  );
});
