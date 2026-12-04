import assert from "node:assert/strict";
import test from "node:test";
import { assertEvalCaseTokensKnown, customerIdForEvalToken } from "./eval-demo-token.js";

test("customerIdForEvalToken resolves known demo tokens", () => {
  assert.equal(customerIdForEvalToken("demo-customer-001"), "customer-001");
  assert.equal(customerIdForEvalToken("demo-customer-002"), "customer-002");
});

test("customerIdForEvalToken fails closed on unknown demo tokens", () => {
  assert.throws(() => customerIdForEvalToken("demo-customer-999"), /unknown demo token/);
});

test("assertEvalCaseTokensKnown fails closed when any case has an unknown token", () => {
  assert.throws(
    () =>
      assertEvalCaseTokensKnown([{ token: "demo-customer-001" }, { token: "demo-customer-999" }]),
    /unknown demo token in eval case: demo-customer-999/,
  );
});
