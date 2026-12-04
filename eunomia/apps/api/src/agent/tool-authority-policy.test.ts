import assert from "node:assert/strict";
import test from "node:test";
import { evaluateToolAuthority, getToolAuthorityRegistry } from "./tool-authority-policy.js";

test("authority registry keeps one rule per tool with required guardrails", () => {
  const registry = getToolAuthorityRegistry();
  assert.ok(registry.length > 0);

  const uniqueTools = new Set(registry.map((rule) => rule.tool));
  assert.equal(uniqueTools.size, registry.length);

  for (const rule of registry) {
    assert.deepEqual(rule.requiredGuardrails, ["input_precheck", "intent_policy", "output_check"]);
    assert.ok(rule.allowedIntents.length > 0);
    assert.match(rule.action, /\S+/);
  }
});

test("authority registry is immutable and cannot be widened at runtime", () => {
  const registry = getToolAuthorityRegistry();
  const original = evaluateToolAuthority("coverage", "getAccountDetails");
  assert.equal(original.allowed, false);

  assert.throws(() => {
    const mutable = registry[0] as unknown as { allowedIntents: string[] };
    mutable.allowedIntents.push("coverage");
  });

  const afterMutationAttempt = evaluateToolAuthority("coverage", "getAccountDetails");
  assert.equal(afterMutationAttempt.allowed, false);
});

test("tool authority allows the intended intent-tool mapping", () => {
  const allowed = evaluateToolAuthority("balance", "getAccountDetails");
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.requiresReviewerApproval, false);
});

test("tool authority denies cross-intent tool access", () => {
  const denied = evaluateToolAuthority("coverage", "getAccountDetails");
  assert.equal(denied.allowed, false);
  assert.match(denied.reason, /not authorised/i);
  assert.equal(denied.requiresReviewerApproval, true);
});
