import assert from "node:assert/strict";
import test from "node:test";
import {
  customerIdForDemoToken,
  DEMO_AUTH_TOKEN_MAP,
  DEMO_AUTH_TOKENS_JSON,
  DEFAULT_DEMO_BEARER_TOKEN,
} from "./demo-tokens.js";

test("demo token constants expose stable defaults", () => {
  assert.equal(DEFAULT_DEMO_BEARER_TOKEN, "demo-customer-001");
  assert.deepEqual(JSON.parse(DEMO_AUTH_TOKENS_JSON), DEMO_AUTH_TOKEN_MAP);
});

test("customerIdForDemoToken resolves known tokens and rejects unknown", () => {
  assert.equal(customerIdForDemoToken("demo-customer-001"), "customer-001");
  assert.equal(customerIdForDemoToken("demo-customer-002"), "customer-002");
  for (const n of [3, 4, 5, 6]) {
    assert.equal(customerIdForDemoToken(`demo-customer-00${n}`), `customer-00${n}`);
  }
  assert.equal(customerIdForDemoToken("demo-reviewer-001"), "reviewer-001");
  assert.equal(customerIdForDemoToken("not-a-demo-token"), null);
});
