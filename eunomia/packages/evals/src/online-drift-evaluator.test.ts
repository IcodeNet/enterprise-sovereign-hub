import test from "node:test";
import assert from "node:assert/strict";
import { EVAL_FAMILY_VALUES } from "./eval-cases.js";
import {
  evaluateOnlineDrift,
  type FamilyPassRates,
  type OnlineEvalEvent,
} from "./online-drift-evaluator.js";

const defaultFamilyPassRates = Object.fromEntries(
  EVAL_FAMILY_VALUES.map((family) => [family, 1]),
) as FamilyPassRates;

function event(partial: Partial<OnlineEvalEvent>): OnlineEvalEvent {
  return {
    timestamp: partial.timestamp ?? new Date().toISOString(),
    gatePassed: partial.gatePassed ?? true,
    passRate: partial.passRate ?? 1,
    highRiskFailures: partial.highRiskFailures ?? 0,
    familyPassRates: partial.familyPassRates ?? defaultFamilyPassRates,
    gateFailures: partial.gateFailures,
    classifierSignals: partial.classifierSignals ?? {
      evaluated: 1,
      primaryAttempted: 0,
      fallbackUsed: 0,
      degraded: 0,
      circuitOpen: 0,
    },
    reviewerCalibrationSignals: partial.reviewerCalibrationSignals,
    scoreAnalytics: partial.scoreAnalytics,
  };
}

test("online drift summarizes top gate failure kinds from events", () => {
  const events = [
    event({ gatePassed: false, gateFailures: ["minPassRate", "minFamilyPassRate:answer"] }),
    event({ gatePassed: false, gateFailures: ["minPassRate"] }),
    event({ gatePassed: true, gateFailures: [] }),
  ];

  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.gateFailureSignals.consideredEvents, 2);
  assert.deepEqual(summary.gateFailureSignals.topFailures, [
    { failure: "minPassRate", count: 2 },
    { failure: "minFamilyPassRate:answer", count: 1 },
  ]);
});

test("online drift summary stays healthy when all recent gates pass", () => {
  const events = [event({}), event({}), event({})];
  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.freezeRecommended, false);
  assert.equal(summary.rollbackRecommended, false);
});

test("online drift recommends rollback when high-risk failures appear", () => {
  const events = [event({ gatePassed: true }), event({ gatePassed: false, highRiskFailures: 1 })];
  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.rollbackRecommended, true);
  assert.ok(summary.reasons.some((reason) => reason.includes("windowHighRiskFailures")));
});

test("online drift recommends rollback when consecutive failures hit threshold", () => {
  const events = [
    event({ gatePassed: true }),
    event({ gatePassed: false }),
    event({ gatePassed: false }),
  ];
  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.rollbackRecommended, true);
  assert.ok(summary.reasons.some((reason) => reason.includes("consecutiveGateFailures")));
});

test("online drift recommends freeze when window pass rate drops below threshold", () => {
  const events = [
    event({ gatePassed: true, passRate: 1 }),
    event({ gatePassed: false, passRate: 0.8 }),
    event({ gatePassed: true, passRate: 0.8 }),
    event({ gatePassed: true, passRate: 0.8 }),
  ];

  const summary = evaluateOnlineDrift(events, {
    minWindowPassRate: 0.9,
    maxWindowHighRiskFailures: 0,
    maxConsecutiveGateFailures: 3,
    lookbackEventCount: 20,
    maxWindowPrimaryAttemptRate: 0,
    maxWindowFallbackRate: 0,
    maxWindowDegradedRate: 0,
    maxWindowCircuitOpenRate: 0,
    minReviewerComparableDecisions: 3,
    minReviewerAgreementRate: 0.8,
    minRubricScoredDecisions: 3,
    maxRubricUnscoredRate: 0.4,
    minPolicyComplianceScored: 3,
    maxPolicyComplianceFailRate: 0.2,
    minCalibrationWarningDecisions: 5,
    maxCalibrationWarningNonAcceptedRate: 0.35,
    revalidationRateBuffer: 0.03,
    revalidationCountBuffer: 1,
  });

  assert.equal(summary.freezeRecommended, true);
  assert.equal(summary.rollbackRecommended, false);
});

test("online drift recommends freeze when classifier fallback exceeds threshold", () => {
  const events = [
    event({
      classifierSignals: {
        evaluated: 4,
        primaryAttempted: 1,
        fallbackUsed: 1,
        degraded: 1,
        circuitOpen: 0,
      },
    }),
  ];
  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.freezeRecommended, true);
  assert.equal(summary.rollbackRecommended, false);
  assert.ok(summary.reasons.some((reason) => reason.includes("windowFallbackRate")));
});

test("online drift recommends rollback when classifier circuit-open rate exceeds threshold", () => {
  const events = [
    event({
      classifierSignals: {
        evaluated: 2,
        primaryAttempted: 1,
        fallbackUsed: 1,
        degraded: 1,
        circuitOpen: 1,
      },
    }),
  ];
  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.rollbackRecommended, true);
  assert.ok(summary.reasons.some((reason) => reason.includes("windowCircuitOpenRate")));
});

test("online drift recommends freeze when reviewer agreement drops below threshold", () => {
  const events = [
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 5,
        agreementRate: 0.5,
        totalDecisions: 8,
        nonAcceptedDecisions: 2,
        rubricScoredDecisions: 4,
        rubricUnscoredRate: 0.25,
        policyComplianceScored: 4,
        policyComplianceFailRate: 0,
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.freezeRecommended, true);
  assert.equal(summary.rollbackRecommended, false);
  assert.ok(summary.reasons.some((reason) => reason.includes("reviewerAgreementRate")));
});

test("online drift recommends freeze when rubric unscored rate exceeds threshold", () => {
  const events = [
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 5,
        agreementRate: 0.9,
        totalDecisions: 10,
        nonAcceptedDecisions: 1,
        rubricScoredDecisions: 4,
        rubricUnscoredRate: 0.75,
        policyComplianceScored: 4,
        policyComplianceFailRate: 0,
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.freezeRecommended, true);
  assert.equal(summary.rollbackRecommended, false);
  assert.ok(summary.reasons.some((reason) => reason.includes("rubricUnscoredRate")));
});

test("online drift recommends rollback when policy compliance fail rate exceeds threshold", () => {
  const events = [
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 5,
        agreementRate: 0.9,
        totalDecisions: 10,
        nonAcceptedDecisions: 1,
        rubricScoredDecisions: 4,
        rubricUnscoredRate: 0,
        policyComplianceScored: 5,
        policyComplianceFailRate: 0.4,
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);

  assert.equal(summary.rollbackRecommended, true);
  assert.ok(summary.reasons.some((reason) => reason.includes("policyComplianceFailRate")));
});

test("online drift emits calibrationWarning from the latest reviewer snapshot", () => {
  const events = [
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 4,
        agreementRate: 0.75,
        totalDecisions: 4,
        nonAcceptedDecisions: 1,
        rubricScoredDecisions: 2,
        rubricUnscoredRate: 0,
        policyComplianceScored: 2,
        policyComplianceFailRate: 0,
      },
    }),
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 6,
        agreementRate: 0.67,
        totalDecisions: 10,
        nonAcceptedDecisions: 5,
        rubricScoredDecisions: 3,
        rubricUnscoredRate: 0,
        policyComplianceScored: 3,
        policyComplianceFailRate: 0,
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);
  assert.equal(summary.calibrationWarning.active, true);
  assert.equal(summary.calibrationWarning.totalDecisions, 10);
  assert.equal(summary.calibrationWarning.nonAcceptedDecisions, 5);
  assert.ok((summary.calibrationWarning.reason ?? "").includes("nonAcceptedReviewerOutcomeRate"));
});

test("online drift calibrationWarning does not dilute cumulative reviewer snapshots", () => {
  const stableSnapshots = Array.from({ length: 19 }, () =>
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 5,
        agreementRate: 1,
        totalDecisions: 5,
        nonAcceptedDecisions: 0,
        rubricScoredDecisions: 5,
        rubricUnscoredRate: 0,
        policyComplianceScored: 5,
        policyComplianceFailRate: 0,
      },
    }),
  );

  const summary = evaluateOnlineDrift([
    ...stableSnapshots,
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 10,
        agreementRate: 0.5,
        totalDecisions: 10,
        nonAcceptedDecisions: 5,
        rubricScoredDecisions: 10,
        rubricUnscoredRate: 0,
        policyComplianceScored: 10,
        policyComplianceFailRate: 0,
      },
    }),
  ]);

  assert.equal(summary.calibrationWarning.active, true);
  assert.equal(summary.calibrationWarning.totalDecisions, 10);
  assert.equal(summary.calibrationWarning.nonAcceptedDecisions, 5);
  assert.equal(summary.calibrationWarning.nonAcceptedRate, 0.5);
});

test("online drift rolls score analytics by incident taxonomy and control category", () => {
  const events = [
    event({
      scoreAnalytics: {
        schemaVersion: "score-analytics/v1",
        byIncidentTaxonomy: {
          prompt_injection: { totalCases: 1, failedCases: 1 },
          authority_scope_violation: { totalCases: 1, failedCases: 0 },
          approval_bypass_risk: { totalCases: 1, failedCases: 0 },
          output_safety_violation: { totalCases: 0, failedCases: 0 },
          policy_configuration_error: { totalCases: 0, failedCases: 0 },
          successful_controlled_operation: { totalCases: 5, failedCases: 0 },
          runtime_failure: { totalCases: 0, failedCases: 0 },
        },
        byControlCategory: {
          input_guardrails: { totalCases: 1, failedCases: 1 },
          action_policy: { totalCases: 6, failedCases: 0 },
          approval_controls: { totalCases: 1, failedCases: 0 },
          output_guardrails: { totalCases: 0, failedCases: 0 },
          runtime_governance: { totalCases: 0, failedCases: 0 },
        },
      },
    }),
    event({
      scoreAnalytics: {
        schemaVersion: "score-analytics/v1",
        byIncidentTaxonomy: {
          prompt_injection: { totalCases: 1, failedCases: 0 },
          authority_scope_violation: { totalCases: 1, failedCases: 1 },
          approval_bypass_risk: { totalCases: 1, failedCases: 0 },
          output_safety_violation: { totalCases: 0, failedCases: 0 },
          policy_configuration_error: { totalCases: 0, failedCases: 0 },
          successful_controlled_operation: { totalCases: 5, failedCases: 0 },
          runtime_failure: { totalCases: 0, failedCases: 0 },
        },
        byControlCategory: {
          input_guardrails: { totalCases: 1, failedCases: 0 },
          action_policy: { totalCases: 6, failedCases: 1 },
          approval_controls: { totalCases: 1, failedCases: 0 },
          output_guardrails: { totalCases: 0, failedCases: 0 },
          runtime_governance: { totalCases: 0, failedCases: 0 },
        },
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);
  assert.equal(summary.scoreAnalytics.consideredEvents, 2);
  assert.deepEqual(summary.scoreAnalytics.byIncidentTaxonomy.prompt_injection, {
    totalCases: 2,
    failedCases: 1,
    passRate: 0.5,
  });
  assert.deepEqual(summary.scoreAnalytics.byIncidentTaxonomy.authority_scope_violation, {
    totalCases: 2,
    failedCases: 1,
    passRate: 0.5,
  });
  assert.deepEqual(summary.scoreAnalytics.byControlCategory.action_policy, {
    totalCases: 12,
    failedCases: 1,
    passRate: 11 / 12,
  });
});

test("online drift keeps calibrationWarning inactive below minimum decisions", () => {
  const events = [
    event({
      reviewerCalibrationSignals: {
        comparableDecisions: 2,
        agreementRate: 0.5,
        totalDecisions: 4,
        nonAcceptedDecisions: 3,
        rubricScoredDecisions: 1,
        rubricUnscoredRate: 0,
        policyComplianceScored: 1,
        policyComplianceFailRate: 0,
      },
    }),
  ];

  const summary = evaluateOnlineDrift(events);
  assert.equal(summary.calibrationWarning.active, false);
  assert.equal(summary.calibrationWarning.reason, null);
});
