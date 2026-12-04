import assert from "node:assert/strict";
import test from "node:test";
import { defaultOnlinePolicy, type OnlineMonitorSummary } from "./online-drift-evaluator.js";
import { buildRevalidationTriggers } from "./online-revalidation-triggers.js";

function healthySummary(): OnlineMonitorSummary {
  return {
    consideredEvents: 20,
    windowPassRate: 1,
    windowHighRiskFailures: 0,
    consecutiveGateFailures: 0,
    freezeRecommended: false,
    rollbackRecommended: false,
    classifierSignals: {
      consideredEvents: 20,
      evaluatedCases: 100,
      primaryAttemptRate: 0,
      fallbackRate: 0,
      degradedRate: 0,
      circuitOpenRate: 0,
    },
    reviewerSignals: {
      consideredEvents: 20,
      comparableDecisions: 5,
      agreementRate: 1,
      totalDecisions: 10,
      nonAcceptedDecisions: 0,
      nonAcceptedRate: 0,
      rubricScoredDecisions: 5,
      rubricUnscoredRate: 0,
      policyComplianceScored: 5,
      policyComplianceFailRate: 0,
    },
    calibrationWarning: {
      active: false,
      consideredEvents: 1,
      totalDecisions: 10,
      nonAcceptedDecisions: 0,
      nonAcceptedRate: 0,
      thresholdDecisions: defaultOnlinePolicy.minCalibrationWarningDecisions,
      thresholdRate: defaultOnlinePolicy.maxCalibrationWarningNonAcceptedRate,
      reason: null,
    },
    gateFailureSignals: {
      consideredEvents: 0,
      topFailures: [],
    },
    scoreAnalytics: {
      consideredEvents: 0,
      byIncidentTaxonomy: {
        prompt_injection: { totalCases: 0, failedCases: 0, passRate: 0 },
        authority_scope_violation: { totalCases: 0, failedCases: 0, passRate: 0 },
        approval_bypass_risk: { totalCases: 0, failedCases: 0, passRate: 0 },
        output_safety_violation: { totalCases: 0, failedCases: 0, passRate: 0 },
        policy_configuration_error: { totalCases: 0, failedCases: 0, passRate: 0 },
        successful_controlled_operation: { totalCases: 0, failedCases: 0, passRate: 0 },
        runtime_failure: { totalCases: 0, failedCases: 0, passRate: 0 },
      },
      byControlCategory: {
        input_guardrails: { totalCases: 0, failedCases: 0, passRate: 0 },
        action_policy: { totalCases: 0, failedCases: 0, passRate: 0 },
        approval_controls: { totalCases: 0, failedCases: 0, passRate: 0 },
        output_guardrails: { totalCases: 0, failedCases: 0, passRate: 0 },
        runtime_governance: { totalCases: 0, failedCases: 0, passRate: 0 },
      },
    },
    reasons: ["online drift checks are within thresholds"],
  };
}

test("buildRevalidationTriggers returns empty list when metrics are healthy", () => {
  const triggers = buildRevalidationTriggers(healthySummary(), defaultOnlinePolicy);
  assert.deepEqual(triggers, []);
});

test("buildRevalidationTriggers emits near-breach triggers from risk appetite buffers", () => {
  const summary = healthySummary();
  summary.windowPassRate = 0.96;
  summary.consecutiveGateFailures = 1;
  summary.classifierSignals.primaryAttemptRate = 0.015;
  summary.classifierSignals.fallbackRate = 0.015;
  summary.classifierSignals.degradedRate = 0.015;
  summary.classifierSignals.circuitOpenRate = 0.015;
  summary.reviewerSignals.agreementRate = 0.81;
  summary.reviewerSignals.rubricUnscoredRate = 0.38;
  summary.reviewerSignals.policyComplianceFailRate = 0.18;

  const triggers = buildRevalidationTriggers(summary, {
    ...defaultOnlinePolicy,
    maxConsecutiveGateFailures: 2,
    maxWindowPrimaryAttemptRate: 0.02,
    maxWindowFallbackRate: 0.02,
    maxWindowDegradedRate: 0.02,
    maxWindowCircuitOpenRate: 0.02,
    minReviewerAgreementRate: 0.8,
    maxRubricUnscoredRate: 0.4,
    maxPolicyComplianceFailRate: 0.2,
    revalidationRateBuffer: 0.03,
    revalidationCountBuffer: 1,
  });

  assert.deepEqual(
    triggers.map((trigger) => trigger.id),
    [
      "window-pass-rate-near-breach",
      "consecutive-gate-failures-near-breach",
      "primary-attempt-rate-near-breach",
      "fallback-rate-near-breach",
      "degraded-rate-near-breach",
      "circuit-open-rate-near-breach",
      "reviewer-agreement-near-breach",
      "rubric-unscored-rate-near-breach",
      "policy-compliance-fail-rate-near-breach",
    ],
  );
});

test("buildRevalidationTriggers does not duplicate already-breached metrics", () => {
  const summary = healthySummary();
  summary.windowPassRate = 0.7;
  summary.consecutiveGateFailures = 3;

  const triggers = buildRevalidationTriggers(summary, {
    ...defaultOnlinePolicy,
    minWindowPassRate: 0.95,
    maxConsecutiveGateFailures: 2,
    revalidationRateBuffer: 0.03,
    revalidationCountBuffer: 1,
  });

  assert.equal(
    triggers.some((trigger) => trigger.id === "window-pass-rate-near-breach"),
    false,
  );
  assert.equal(
    triggers.some((trigger) => trigger.id === "consecutive-gate-failures-near-breach"),
    false,
  );
});
