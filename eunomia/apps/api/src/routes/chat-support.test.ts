import assert from "node:assert/strict";
import test from "node:test";
import type { IntentPolicyDecision } from "../agent/action-policy.js";
import { summarisePolicyDecision } from "./chat-support.js";

function decisionFixture(allowed: boolean): IntentPolicyDecision {
  return {
    intent: "simulation",
    allowed,
    reason: allowed ? "allowed for test" : "denied for test",
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: true,
    approvalActionType: "run_projection_simulation",
  };
}

test("summarisePolicyDecision maps allowed decisions to allow summary", () => {
  const summary = summarisePolicyDecision(decisionFixture(true));

  assert.deepEqual(summary, {
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: true,
    decision: "allow",
  });
});

test("summarisePolicyDecision maps denied decisions to deny summary", () => {
  const summary = summarisePolicyDecision(decisionFixture(false));

  assert.deepEqual(summary, {
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: true,
    decision: "deny",
  });
});
