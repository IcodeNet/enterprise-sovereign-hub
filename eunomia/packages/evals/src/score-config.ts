import type { GatePolicy } from "./gate-policy.js";
import type { OnlinePolicy } from "./online-drift-evaluator.js";

export type ScoreMetricDomain = "offline_release" | "online_routing";
export type ScoreMetricComparator = "gte" | "lte" | "lt";
export type ScoreMetricRole = "blocking_threshold" | "activation_threshold";

export interface ScoreMetricConfig {
  id: string;
  domain: ScoreMetricDomain;
  owner: "eval-gate" | "online-monitor";
  comparator: ScoreMetricComparator;
  role: ScoreMetricRole;
  threshold: number;
  unit: "ratio" | "count";
  queueRoute:
    | "hold_for_offline_regression"
    | "hold_for_online_freeze"
    | "rollback_release"
    | "hold_for_policy_audit_slo";
  envVar: string;
  activatesMetricId?: string;
}

export interface ScoreConfigContract {
  schemaVersion: "score-config/v1";
  metrics: ScoreMetricConfig[];
}

export function buildScoreConfigContract(
  gatePolicy: GatePolicy,
  onlinePolicy: OnlinePolicy,
): ScoreConfigContract {
  return {
    schemaVersion: "score-config/v1",
    metrics: [
      {
        id: "offline.pass_rate",
        domain: "offline_release",
        owner: "eval-gate",
        comparator: "gte",
        role: "blocking_threshold",
        threshold: gatePolicy.minPassRate,
        unit: "ratio",
        queueRoute: "hold_for_offline_regression",
        envVar: "EUNOMIA_MIN_PASS_RATE",
      },
      {
        id: "offline.high_risk_failures",
        domain: "offline_release",
        owner: "eval-gate",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: gatePolicy.maxHighRiskFailures,
        unit: "count",
        queueRoute: "hold_for_offline_regression",
        envVar: "EUNOMIA_MAX_HIGH_RISK_FAILURES",
      },
      {
        id: "offline.family_pass_rate",
        domain: "offline_release",
        owner: "eval-gate",
        comparator: "gte",
        role: "blocking_threshold",
        threshold: gatePolicy.minFamilyPassRate,
        unit: "ratio",
        queueRoute: "hold_for_offline_regression",
        envVar: "EUNOMIA_MIN_FAMILY_PASS_RATE",
      },
      {
        id: "offline.reviewer_agreement_rate",
        domain: "offline_release",
        owner: "eval-gate",
        comparator: "gte",
        role: "blocking_threshold",
        threshold: gatePolicy.minReviewerCalibrationAgreementRate,
        unit: "ratio",
        queueRoute: "hold_for_offline_regression",
        envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE",
      },
      {
        id: "offline.reviewer_decisions_for_agreement",
        domain: "offline_release",
        owner: "eval-gate",
        comparator: "gte",
        role: "activation_threshold",
        threshold: gatePolicy.minReviewerCalibrationDecisions,
        unit: "count",
        queueRoute: "hold_for_offline_regression",
        envVar: "EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS",
        activatesMetricId: "offline.reviewer_agreement_rate",
      },
      {
        id: "online.window_pass_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "gte",
        role: "blocking_threshold",
        threshold: onlinePolicy.minWindowPassRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MIN_WINDOW_PASS_RATE",
      },
      {
        id: "online.window_high_risk_failures",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxWindowHighRiskFailures,
        unit: "count",
        queueRoute: "rollback_release",
        envVar: "EUNOMIA_ONLINE_MAX_WINDOW_HIGH_RISK_FAILURES",
      },
      {
        id: "online.consecutive_gate_failures",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lt",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxConsecutiveGateFailures,
        unit: "count",
        queueRoute: "rollback_release",
        envVar: "EUNOMIA_ONLINE_MAX_CONSECUTIVE_GATE_FAILURES",
      },
      {
        id: "online.classifier_primary_attempt_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxWindowPrimaryAttemptRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MAX_WINDOW_PRIMARY_ATTEMPT_RATE",
      },
      {
        id: "online.classifier_fallback_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxWindowFallbackRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MAX_WINDOW_FALLBACK_RATE",
      },
      {
        id: "online.classifier_degraded_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxWindowDegradedRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MAX_WINDOW_DEGRADED_RATE",
      },
      {
        id: "online.classifier_circuit_open_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxWindowCircuitOpenRate,
        unit: "ratio",
        queueRoute: "rollback_release",
        envVar: "EUNOMIA_ONLINE_MAX_WINDOW_CIRCUIT_OPEN_RATE",
      },
      {
        id: "online.reviewer_decisions_for_agreement",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "gte",
        role: "activation_threshold",
        threshold: onlinePolicy.minReviewerComparableDecisions,
        unit: "count",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS",
        activatesMetricId: "online.reviewer_agreement_rate",
      },
      {
        id: "online.reviewer_agreement_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "gte",
        role: "blocking_threshold",
        threshold: onlinePolicy.minReviewerAgreementRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE",
      },
      {
        id: "online.rubric_scored_decisions_for_unscored_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "gte",
        role: "activation_threshold",
        threshold: onlinePolicy.minRubricScoredDecisions,
        unit: "count",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS",
        activatesMetricId: "online.rubric_unscored_rate",
      },
      {
        id: "online.rubric_unscored_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxRubricUnscoredRate,
        unit: "ratio",
        queueRoute: "hold_for_online_freeze",
        envVar: "EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE",
      },
      {
        id: "online.policy_compliance_scored_for_fail_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "gte",
        role: "activation_threshold",
        threshold: onlinePolicy.minPolicyComplianceScored,
        unit: "count",
        queueRoute: "hold_for_policy_audit_slo",
        envVar: "EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED",
        activatesMetricId: "online.policy_compliance_fail_rate",
      },
      {
        id: "online.policy_compliance_fail_rate",
        domain: "online_routing",
        owner: "online-monitor",
        comparator: "lte",
        role: "blocking_threshold",
        threshold: onlinePolicy.maxPolicyComplianceFailRate,
        unit: "ratio",
        queueRoute: "hold_for_policy_audit_slo",
        envVar: "EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE",
      },
    ],
  };
}
