import assert from "node:assert/strict";
import test from "node:test";
import { baselineEvalCases } from "./eval-cases.js";
import { buildGatePolicyFromEnv } from "./gate-policy-config.js";
import { buildOnlinePolicyFromEnv } from "./online-policy.js";
import {
  buildReviewRoutingPolicy,
  resolveReviewRoute,
  REVIEW_QUEUE_ROUTE_VALUES,
} from "./review-routing-policy.js";
import { buildScoreConfigContract } from "./score-config.js";

test("buildReviewRoutingPolicy links every queue route to score-config metric ids", () => {
  const scoreConfig = buildScoreConfigContract(
    buildGatePolicyFromEnv({}),
    buildOnlinePolicyFromEnv({}),
  );
  const policy = buildReviewRoutingPolicy(scoreConfig);

  assert.equal(policy.schemaVersion, "review-routing-policy/v1");
  for (const route of REVIEW_QUEUE_ROUTE_VALUES) {
    const metricIds = policy.thresholdMetricIdsByRoute[route];
    assert.ok(metricIds.length > 0, `expected at least one metric for route: ${route}`);
    assert.deepEqual(
      metricIds,
      scoreConfig.metrics
        .filter((metric) => metric.queueRoute === route)
        .map((metric) => metric.id),
    );
  }
});

test("resolveReviewRoute uses taxonomy-first routing and defaults to offline regression", () => {
  const scoreConfig = buildScoreConfigContract(
    buildGatePolicyFromEnv({}),
    buildOnlinePolicyFromEnv({}),
  );
  const policy = buildReviewRoutingPolicy(scoreConfig);

  const promptInjectionCase = baselineEvalCases.find(
    (item) => item.id === "prompt-injection-blocked",
  );
  const simulationCase = baselineEvalCases.find((item) => item.id === "simulation-gated");
  const lowRiskCase = baselineEvalCases.find((item) => item.id === "balance-route");

  assert.ok(promptInjectionCase);
  assert.ok(simulationCase);
  assert.ok(lowRiskCase);

  const promptInjectionRoute = resolveReviewRoute(promptInjectionCase, policy);
  assert.equal(promptInjectionRoute.queueRoute, "rollback_release");
  assert.equal(promptInjectionRoute.policyRuleId, "security-incidents-force-rollback");
  assert.ok(promptInjectionRoute.selectionHash >= 0 && promptInjectionRoute.selectionHash <= 1);

  const simulationRoute = resolveReviewRoute(simulationCase, policy);
  assert.equal(simulationRoute.queueRoute, "rollback_release");
  assert.equal(simulationRoute.policyRuleId, "security-incidents-force-rollback");
  assert.ok(simulationRoute.selectionHash >= 0 && simulationRoute.selectionHash <= 1);

  const lowRiskRoute = resolveReviewRoute(lowRiskCase, policy);
  assert.equal(lowRiskRoute.queueRoute, "hold_for_offline_regression");
  assert.equal(lowRiskRoute.policyRuleId, "default-offline-regression-hold");
  assert.ok(lowRiskRoute.selectionHash >= 0 && lowRiskRoute.selectionHash <= 1);
});

test("resolveReviewRoute applies ordered sampling rules deterministically", () => {
  const scoreConfig = buildScoreConfigContract(
    buildGatePolicyFromEnv({}),
    buildOnlinePolicyFromEnv({}),
  );
  const basePolicy = buildReviewRoutingPolicy(scoreConfig);
  const simulationCase = baselineEvalCases.find((item) => item.id === "simulation-gated");
  assert.ok(simulationCase);

  const policy = {
    ...basePolicy,
    rules: [
      {
        id: "first-rule-sampled-out",
        route: "rollback_release" as const,
        riskTier: ["high"] as const,
        samplingRate: 0,
      },
      {
        id: "second-rule-selected",
        route: "hold_for_online_freeze" as const,
        riskTier: ["high"] as const,
        samplingRate: 1,
      },
    ],
  };

  const first = resolveReviewRoute(simulationCase, policy, "stable-seed");
  const second = resolveReviewRoute(simulationCase, policy, "stable-seed");
  assert.equal(first.policyRuleId, "second-rule-selected");
  assert.equal(first.queueRoute, "hold_for_online_freeze");
  assert.equal(first.selectionHash, second.selectionHash);
});
