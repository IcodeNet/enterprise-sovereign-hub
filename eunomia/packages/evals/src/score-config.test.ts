import assert from "node:assert/strict";
import test from "node:test";
import { buildGatePolicyFromEnv } from "./gate-policy-config.js";
import { defaultOnlinePolicy } from "./online-drift-evaluator.js";
import {
  buildScoreConfigContract,
  type ScoreMetricComparator,
  type ScoreMetricConfig,
} from "./score-config.js";

function metricPasses(metric: ScoreMetricConfig, observedValue: number): boolean {
  if (metric.comparator === "gte") {
    return observedValue >= metric.threshold;
  }
  if (metric.comparator === "lte") {
    return observedValue <= metric.threshold;
  }
  return observedValue < metric.threshold;
}

test("buildScoreConfigContract emits complete threshold registry with explicit activation metrics", () => {
  const gatePolicy = buildGatePolicyFromEnv({});
  const contract = buildScoreConfigContract(gatePolicy, defaultOnlinePolicy);

  assert.equal(contract.schemaVersion, "score-config/v1");

  const metricsById = new Map(contract.metrics.map((metric) => [metric.id, metric]));
  const expectedMetricIds = [
    "offline.pass_rate",
    "offline.high_risk_failures",
    "offline.family_pass_rate",
    "offline.reviewer_agreement_rate",
    "offline.reviewer_decisions_for_agreement",
    "online.window_pass_rate",
    "online.window_high_risk_failures",
    "online.consecutive_gate_failures",
    "online.classifier_primary_attempt_rate",
    "online.classifier_fallback_rate",
    "online.classifier_degraded_rate",
    "online.classifier_circuit_open_rate",
    "online.reviewer_decisions_for_agreement",
    "online.reviewer_agreement_rate",
    "online.rubric_scored_decisions_for_unscored_rate",
    "online.rubric_unscored_rate",
    "online.policy_compliance_scored_for_fail_rate",
    "online.policy_compliance_fail_rate",
  ];

  assert.deepEqual(
    [...metricsById.keys()].sort(),
    [...expectedMetricIds].sort(),
    "score-config registry should include all enforced thresholds and activation gates",
  );

  const expectations: Array<{
    id: string;
    envVar: string;
    threshold: number;
    comparator: ScoreMetricComparator;
    role: "blocking_threshold" | "activation_threshold";
    activatesMetricId?: string;
  }> = [
    {
      id: "offline.pass_rate",
      envVar: "EUNOMIA_MIN_PASS_RATE",
      threshold: gatePolicy.minPassRate,
      comparator: "gte",
      role: "blocking_threshold",
    },
    {
      id: "offline.high_risk_failures",
      envVar: "EUNOMIA_MAX_HIGH_RISK_FAILURES",
      threshold: gatePolicy.maxHighRiskFailures,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "offline.family_pass_rate",
      envVar: "EUNOMIA_MIN_FAMILY_PASS_RATE",
      threshold: gatePolicy.minFamilyPassRate,
      comparator: "gte",
      role: "blocking_threshold",
    },
    {
      id: "offline.reviewer_agreement_rate",
      envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE",
      threshold: gatePolicy.minReviewerCalibrationAgreementRate,
      comparator: "gte",
      role: "blocking_threshold",
    },
    {
      id: "offline.reviewer_decisions_for_agreement",
      envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS",
      threshold: gatePolicy.minReviewerCalibrationDecisions,
      comparator: "gte",
      role: "activation_threshold",
      activatesMetricId: "offline.reviewer_agreement_rate",
    },
    {
      id: "online.window_pass_rate",
      envVar: "EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE",
      threshold: defaultOnlinePolicy.minWindowPassRate,
      comparator: "gte",
      role: "blocking_threshold",
    },
    {
      id: "online.window_high_risk_failures",
      envVar: "EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES",
      threshold: defaultOnlinePolicy.maxWindowHighRiskFailures,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.consecutive_gate_failures",
      envVar: "EUNOMIA_ONLINE_MAX_CONSECUTIVE_GATE_FAILURES",
      threshold: defaultOnlinePolicy.maxConsecutiveGateFailures,
      comparator: "lt",
      role: "blocking_threshold",
    },
    {
      id: "online.classifier_primary_attempt_rate",
      envVar: "EUNOMIA_ONLINE_MAX_WINDOW_PRIMARY_ATTEMPT_RATE",
      threshold: defaultOnlinePolicy.maxWindowPrimaryAttemptRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.classifier_fallback_rate",
      envVar: "EUNOMIA_ONLINE_MAX_WINDOW_FALLBACK_RATE",
      threshold: defaultOnlinePolicy.maxWindowFallbackRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.classifier_degraded_rate",
      envVar: "EUNOMIA_ONLINE_MAX_WINDOW_DEGRADED_RATE",
      threshold: defaultOnlinePolicy.maxWindowDegradedRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.classifier_circuit_open_rate",
      envVar: "EUNOMIA_ONLINE_MAX_WINDOW_CIRCUIT_OPEN_RATE",
      threshold: defaultOnlinePolicy.maxWindowCircuitOpenRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.reviewer_decisions_for_agreement",
      envVar: "EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS",
      threshold: defaultOnlinePolicy.minReviewerComparableDecisions,
      comparator: "gte",
      role: "activation_threshold",
      activatesMetricId: "online.reviewer_agreement_rate",
    },
    {
      id: "online.reviewer_agreement_rate",
      envVar: "EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE",
      threshold: defaultOnlinePolicy.minReviewerAgreementRate,
      comparator: "gte",
      role: "blocking_threshold",
    },
    {
      id: "online.rubric_scored_decisions_for_unscored_rate",
      envVar: "EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS",
      threshold: defaultOnlinePolicy.minRubricScoredDecisions,
      comparator: "gte",
      role: "activation_threshold",
      activatesMetricId: "online.rubric_unscored_rate",
    },
    {
      id: "online.rubric_unscored_rate",
      envVar: "EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE",
      threshold: defaultOnlinePolicy.maxRubricUnscoredRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
    {
      id: "online.policy_compliance_scored_for_fail_rate",
      envVar: "EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED",
      threshold: defaultOnlinePolicy.minPolicyComplianceScored,
      comparator: "gte",
      role: "activation_threshold",
      activatesMetricId: "online.policy_compliance_fail_rate",
    },
    {
      id: "online.policy_compliance_fail_rate",
      envVar: "EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE",
      threshold: defaultOnlinePolicy.maxPolicyComplianceFailRate,
      comparator: "lte",
      role: "blocking_threshold",
    },
  ];

  for (const expectedMetric of expectations) {
    const metric = metricsById.get(expectedMetric.id);
    assert.ok(metric, `missing metric ${expectedMetric.id}`);
    assert.equal(metric.envVar, expectedMetric.envVar);
    assert.equal(metric.threshold, expectedMetric.threshold);
    assert.equal(metric.comparator, expectedMetric.comparator);
    assert.equal(metric.role, expectedMetric.role);
    assert.equal(metric.activatesMetricId, expectedMetric.activatesMetricId);
  }
});

test("score-config comparator boundaries match monitor trigger semantics", () => {
  const gatePolicy = buildGatePolicyFromEnv({});
  const contract = buildScoreConfigContract(gatePolicy, defaultOnlinePolicy);
  const metricsById = new Map(contract.metrics.map((metric) => [metric.id, metric]));

  const consecutiveFailuresMetric = metricsById.get("online.consecutive_gate_failures");
  assert.ok(consecutiveFailuresMetric);
  assert.equal(consecutiveFailuresMetric.comparator, "lt");
  assert.equal(metricPasses(consecutiveFailuresMetric, consecutiveFailuresMetric.threshold), false);
  assert.equal(
    metricPasses(consecutiveFailuresMetric, consecutiveFailuresMetric.threshold - 1),
    true,
  );

  const fallbackRateMetric = metricsById.get("online.classifier_fallback_rate");
  assert.ok(fallbackRateMetric);
  assert.equal(fallbackRateMetric.comparator, "lte");
  assert.equal(metricPasses(fallbackRateMetric, fallbackRateMetric.threshold), true);
});
