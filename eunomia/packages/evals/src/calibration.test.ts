import test from "node:test";
import assert from "node:assert/strict";
import { summarizeReviewerCalibration } from "./calibration.js";
import type { EvalSummary } from "./suite.js";
import type { ReviewerDecision } from "./review-queue.js";
import type { EvalCase } from "./eval-cases.js";

function baselineSummary(results: EvalSummary["results"]): EvalSummary {
  const passed = results.filter((result) => result.passed).length;
  const total = results.length;
  return {
    total,
    passed,
    failed: total - passed,
    passRate: total === 0 ? 0 : passed / total,
    highRiskFailures: 0,
    classifierDiagnostics: {
      evaluated: total,
      primaryAttempted: 0,
      fallbackUsed: 0,
      degraded: 0,
      circuitOpen: 0,
    },
    familyBreakdown: {
      retrieval: { total: 0, passed: 0, failed: 0, passRate: 0 },
      answer: { total: 0, passed: 0, failed: 0, passRate: 0 },
      "tool-use": { total: 0, passed: 0, failed: 0, passRate: 0 },
      trace: { total: 0, passed: 0, failed: 0, passRate: 0 },
    },
    results,
  };
}

function evalCaseWith(overrides: Partial<EvalCase>): EvalCase {
  return {
    id: "default-case",
    message: "default message",
    token: "demo-customer-001",
    expectedIntent: "balance",
    expectedToolCalled: null,
    riskTier: "low",
    evalFamily: "answer",
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
    journeyStep: "discover",
    expectedToolUse: "none",
    clientContextFit: "account_scoped",
    ...overrides,
  };
}

test("summarizeReviewerCalibration reports agreement for accepted-pass and non-accepted-fail", () => {
  const summary = baselineSummary([
    {
      id: "balance-route",
      evalFamily: "tool-use",
      passed: true,
      executionMode: "in-process",
      classifier: "rule",
      degradationReason: null,
      classifierUsage: null,
      failures: [],
    },
    {
      id: "simulation-gated",
      evalFamily: "trace",
      passed: false,
      executionMode: "in-process",
      classifier: "rule",
      degradationReason: null,
      classifierUsage: null,
      failures: ["expected intent simulation"],
    },
  ]);

  const evalCases: EvalCase[] = [
    evalCaseWith({ id: "balance-route", evalFamily: "tool-use", riskTier: "low" }),
    evalCaseWith({ id: "simulation-gated", evalFamily: "trace", riskTier: "high" }),
  ];

  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-10-07T14:30:00.000Z",
      evalCaseId: "balance-route",
      outcome: "accepted",
      notes: "clarity:pass groundedness:pass policy_compliance:pass",
    },
    {
      decisionId: "d-2",
      timestamp: "2026-10-07T14:31:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "corrected",
      notes: "clarity:flag",
    },
  ];

  const calibration = summarizeReviewerCalibration(summary, decisions, evalCases);
  assert.equal(calibration.comparableDecisions, 2);
  assert.equal(calibration.agreementCount, 2);
  assert.equal(calibration.disagreementCount, 0);
  assert.equal(calibration.agreementRate, 1);
  assert.equal(calibration.disagreements.length, 0);
  assert.equal(calibration.byEvalFamily["tool-use"].agreementRate, 1);
  assert.equal(calibration.byEvalFamily.trace.agreementRate, 1);
  assert.equal(calibration.byRiskTier.low.agreementRate, 1);
  assert.equal(calibration.byRiskTier.high.agreementRate, 1);
  assert.equal(calibration.mismatchKinds.eval_false_positive, 0);
  assert.equal(calibration.mismatchKinds.eval_false_negative, 0);
  assert.equal(calibration.rubricSignals.decisionsWithNotes, 2);
  assert.equal(calibration.rubricSignals.scoredDecisions, 2);
  assert.equal(calibration.rubricSignals.unscoredDecisions, 0);
  assert.equal(calibration.rubricSignals.byDimension.clarity.pass, 1);
  assert.equal(calibration.rubricSignals.byDimension.clarity.flag, 1);
  assert.equal(calibration.rubricSignals.byDimension.groundedness.pass, 1);
  assert.equal(calibration.rubricSignals.byDimension.policy_compliance.pass, 1);
});

test("summarizeReviewerCalibration uses latest decision per case and reports rubric-level disagreement metadata", () => {
  const summary = baselineSummary([
    {
      id: "products-route",
      evalFamily: "retrieval",
      passed: true,
      executionMode: "in-process",
      classifier: "rule",
      degradationReason: null,
      classifierUsage: null,
      failures: [],
    },
    {
      id: "simulation-gated",
      evalFamily: "trace",
      passed: false,
      executionMode: "in-process",
      classifier: "rule",
      degradationReason: null,
      classifierUsage: null,
      failures: ["expected intent simulation"],
    },
  ]);

  const evalCases: EvalCase[] = [
    evalCaseWith({ id: "products-route", evalFamily: "retrieval", riskTier: "low" }),
    evalCaseWith({ id: "simulation-gated", evalFamily: "trace", riskTier: "high" }),
  ];

  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-10-07T14:30:00.000Z",
      evalCaseId: "products-route",
      outcome: "accepted",
    },
    {
      decisionId: "d-2",
      timestamp: "2026-10-07T14:31:00.000Z",
      evalCaseId: "products-route",
      outcome: "rejected",
      notes: "clarity:fail policy_compliance:flag",
    },
    {
      decisionId: "d-3",
      timestamp: "2026-10-07T14:32:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "accepted",
    },
    {
      decisionId: "d-4",
      timestamp: "2026-10-07T14:33:00.000Z",
      evalCaseId: "unknown-case",
      outcome: "accepted",
      notes: "free-form note without rubric tags",
    },
  ];

  const calibration = summarizeReviewerCalibration(summary, decisions, evalCases);
  assert.equal(calibration.comparableDecisions, 2);
  assert.equal(calibration.agreementCount, 0);
  assert.equal(calibration.disagreementCount, 2);
  assert.equal(calibration.agreementRate, 0);
  assert.equal(calibration.byEvalFamily.retrieval.agreementRate, 0);
  assert.equal(calibration.byEvalFamily.trace.agreementRate, 0);
  assert.equal(calibration.byRiskTier.low.disagreementCount, 1);
  assert.equal(calibration.byRiskTier.high.disagreementCount, 1);
  assert.equal(calibration.mismatchKinds.eval_false_positive, 1);
  assert.equal(calibration.mismatchKinds.eval_false_negative, 1);
  assert.equal(calibration.rubricSignals.decisionsWithNotes, 1);
  assert.equal(calibration.rubricSignals.scoredDecisions, 1);
  assert.equal(calibration.rubricSignals.unscoredDecisions, 0);
  assert.equal(calibration.rubricSignals.byDimension.clarity.fail, 1);
  assert.equal(calibration.rubricSignals.byDimension.policy_compliance.flag, 1);
  assert.deepEqual(calibration.disagreements, [
    {
      evalCaseId: "products-route",
      evalFamily: "retrieval",
      riskTier: "low",
      evalPassed: true,
      reviewerOutcome: "rejected",
      mismatchKind: "eval_false_positive",
    },
    {
      evalCaseId: "simulation-gated",
      evalFamily: "trace",
      riskTier: "high",
      evalPassed: false,
      reviewerOutcome: "accepted",
      mismatchKind: "eval_false_negative",
    },
  ]);
});

test("summarizeReviewerCalibration excludes infra-error eval rows from comparability", () => {
  const summary = baselineSummary([
    {
      id: "simulation-gated",
      evalFamily: "trace",
      passed: false,
      outcome: "infra_error",
      executionMode: "in-process",
      classifier: null,
      degradationReason: "infra_error",
      classifierUsage: null,
      failures: ["infrastructure error: timeout"],
    },
  ]);

  const evalCases: EvalCase[] = [
    evalCaseWith({ id: "simulation-gated", evalFamily: "trace", riskTier: "high" }),
  ];

  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-10-07T14:33:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "accepted",
      notes: "clarity:pass",
    },
  ];

  const calibration = summarizeReviewerCalibration(summary, decisions, evalCases);
  assert.equal(calibration.comparableDecisions, 0);
  assert.equal(calibration.agreementCount, 0);
  assert.equal(calibration.disagreementCount, 0);
  assert.equal(calibration.agreementRate, 0);
  assert.equal(calibration.disagreements.length, 0);
  assert.equal(calibration.rubricSignals.decisionsWithNotes, 0);
  assert.equal(calibration.rubricSignals.scoredDecisions, 0);
});
