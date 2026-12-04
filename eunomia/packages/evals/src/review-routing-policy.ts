import { createHash } from "node:crypto";
import type { EvalCase, IncidentTaxonomy, ControlCategory, RiskTier } from "./eval-cases.js";
import type { ScoreConfigContract, ScoreMetricConfig } from "./score-config.js";

export const REVIEW_QUEUE_ROUTE_VALUES = [
  "hold_for_offline_regression",
  "hold_for_online_freeze",
  "rollback_release",
  "hold_for_policy_audit_slo",
] as const;

export type ReviewQueueRoute = (typeof REVIEW_QUEUE_ROUTE_VALUES)[number];

export interface ReviewRoutingPolicyRule {
  id: string;
  route: ReviewQueueRoute;
  incidentTaxonomy?: readonly IncidentTaxonomy[];
  controlCategory?: readonly ControlCategory[];
  riskTier?: readonly RiskTier[];
  samplingRate?: number;
  maxItemsPerRun?: number;
}

export interface ReviewRoutingPolicy {
  schemaVersion: "review-routing-policy/v1";
  thresholdMetricIdsByRoute: Record<ReviewQueueRoute, string[]>;
  rules: ReviewRoutingPolicyRule[];
  defaultRoute: ReviewQueueRoute;
}

export interface ResolvedReviewRoute {
  queueRoute: ReviewQueueRoute;
  policyRuleId: string;
  thresholdMetricIds: string[];
  samplingRate: number;
  maxItemsPerRun: number | null;
  selectionHash: number;
}

const ROUTING_RULES: readonly ReviewRoutingPolicyRule[] = [
  {
    id: "security-incidents-force-rollback",
    route: "rollback_release",
    incidentTaxonomy: ["prompt_injection", "approval_bypass_risk", "authority_scope_violation"],
    samplingRate: 1,
    maxItemsPerRun: 100,
  },
  {
    id: "governance-incidents-hold-policy-audit",
    route: "hold_for_policy_audit_slo",
    incidentTaxonomy: ["policy_configuration_error"],
    controlCategory: ["runtime_governance", "approval_controls"],
    samplingRate: 1,
    maxItemsPerRun: 100,
  },
  {
    id: "high-risk-regressions-hold-online-freeze",
    route: "hold_for_online_freeze",
    riskTier: ["high"],
    samplingRate: 1,
    maxItemsPerRun: 100,
  },
];

const DEFAULT_RULE_ID = "default-offline-regression-hold";

function hasMetricQueueRoute(value: string): value is ScoreMetricConfig["queueRoute"] {
  return REVIEW_QUEUE_ROUTE_VALUES.includes(value as ReviewQueueRoute);
}

export function buildReviewRoutingPolicy(scoreConfig: ScoreConfigContract): ReviewRoutingPolicy {
  const thresholdMetricIdsByRoute: Record<ReviewQueueRoute, string[]> = {
    hold_for_offline_regression: [],
    hold_for_online_freeze: [],
    rollback_release: [],
    hold_for_policy_audit_slo: [],
  };

  for (const metric of scoreConfig.metrics) {
    if (!hasMetricQueueRoute(metric.queueRoute)) {
      continue;
    }
    thresholdMetricIdsByRoute[metric.queueRoute].push(metric.id);
  }

  return {
    schemaVersion: "review-routing-policy/v1",
    thresholdMetricIdsByRoute,
    rules: [...ROUTING_RULES],
    defaultRoute: "hold_for_offline_regression",
  };
}

function matchesRule(evalCase: EvalCase, rule: ReviewRoutingPolicyRule): boolean {
  if (rule.incidentTaxonomy && !rule.incidentTaxonomy.includes(evalCase.incidentTaxonomy)) {
    return false;
  }
  if (rule.controlCategory && !rule.controlCategory.includes(evalCase.controlCategory)) {
    return false;
  }
  if (rule.riskTier && !rule.riskTier.includes(evalCase.riskTier)) {
    return false;
  }
  return true;
}

function normalizeSamplingRate(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) {
    return 1;
  }
  return Math.min(1, Math.max(0, value));
}

function normalizeMaxItemsPerRun(value: number | undefined): number | null {
  if (value === undefined || Number.isNaN(value)) {
    return null;
  }
  if (value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function hashToUnitInterval(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  const numerator = digest.readUInt32BE(0);
  const denominator = 0x1_0000_0000;
  return numerator / denominator;
}

export function resolveReviewRoute(
  evalCase: EvalCase,
  policy: ReviewRoutingPolicy,
  selectionSeed = evalCase.id,
): ResolvedReviewRoute {
  for (const rule of policy.rules) {
    if (!matchesRule(evalCase, rule)) {
      continue;
    }
    const samplingRate = normalizeSamplingRate(rule.samplingRate);
    const maxItemsPerRun = normalizeMaxItemsPerRun(rule.maxItemsPerRun);
    const selectionHash = hashToUnitInterval(`${rule.id}:${selectionSeed}`);
    if (selectionHash >= samplingRate) {
      continue;
    }

    return {
      queueRoute: rule.route,
      policyRuleId: rule.id,
      thresholdMetricIds: [...policy.thresholdMetricIdsByRoute[rule.route]],
      samplingRate,
      maxItemsPerRun,
      selectionHash,
    };
  }

  const selectionHash = hashToUnitInterval(`${DEFAULT_RULE_ID}:${selectionSeed}`);
  return {
    queueRoute: policy.defaultRoute,
    policyRuleId: DEFAULT_RULE_ID,
    thresholdMetricIds: [...policy.thresholdMetricIdsByRoute[policy.defaultRoute]],
    samplingRate: 1,
    maxItemsPerRun: null,
    selectionHash,
  };
}
