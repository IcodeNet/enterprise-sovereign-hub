import assert from "node:assert/strict";
import test from "node:test";
import { evaluateIntentPolicy } from "./action-policy.js";

test("unknown intent is denied by default", () => {
  const decision = evaluateIntentPolicy("unknown");
  assert.equal(decision.allowed, false);
  assert.equal(decision.riskTier, "high");
  assert.match(decision.reason, /default deny/i);
});

test("simulation intent is allowed only as reviewer-gated sensitive action", () => {
  const decision = evaluateIntentPolicy("simulation");
  assert.equal(decision.allowed, true);
  assert.equal(decision.riskTier, "high");
  assert.equal(decision.actionClass, "sensitive");
  assert.equal(decision.requiresReviewerApproval, true);
  assert.equal(decision.approvalActionType, "run_projection_simulation");
});

test("read intents are low-risk and allowed", () => {
  const decision = evaluateIntentPolicy("balance");
  assert.equal(decision.allowed, true);
  assert.equal(decision.riskTier, "low");
  assert.equal(decision.actionClass, "read");
  assert.equal(decision.requiresReviewerApproval, false);
  assert.equal(decision.approvalActionType, null);
});
