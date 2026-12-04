import test from "node:test";
import assert from "node:assert/strict";
import { POLICY_AUDIT_OUTCOMES, POLICY_AUDIT_STRICT_POLICY } from "./strict-policy.js";

test("strict policy metadata is present and non-empty", () => {
  assert.match(POLICY_AUDIT_STRICT_POLICY.policyId, /\S+/);
  assert.match(POLICY_AUDIT_STRICT_POLICY.version, /\S+/);
  assert.match(POLICY_AUDIT_STRICT_POLICY.owner, /\S+/);
});

test("policy outcomes are unique", () => {
  assert.equal(new Set(POLICY_AUDIT_OUTCOMES).size, POLICY_AUDIT_OUTCOMES.length);
});

test("strict-compatible outcomes are unique, non-empty, and subset of all outcomes", () => {
  assert.ok(POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes.length > 0);
  assert.equal(
    new Set(POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes).size,
    POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes.length,
  );

  const allOutcomes = new Set(POLICY_AUDIT_OUTCOMES);
  for (const outcome of POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes) {
    assert.ok(
      allOutcomes.has(outcome),
      `strict outcome ${outcome} must exist in POLICY_AUDIT_OUTCOMES`,
    );
  }
});
