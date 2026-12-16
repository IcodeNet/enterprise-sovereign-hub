import assert from "node:assert/strict";
import test from "node:test";
import type { AuthenticatedUser } from "./identity.js";
import { ACTION_ROLES, canSeeRecord, listScope, mayPerform } from "./permissions.js";

const customer: AuthenticatedUser = { customerId: "customer-001", tokenId: "t1", role: "customer" };
const reviewer: AuthenticatedUser = { customerId: "reviewer-001", tokenId: "t2", role: "reviewer" };

test("each role-limited action is allowed for its one role only", () => {
  // The whole table, so a new action or a changed role shows up here on purpose.
  assert.deepEqual(
    Object.fromEntries(Object.entries(ACTION_ROLES).map(([action, rule]) => [action, rule.role])),
    {
      "approval.decide": "reviewer",
      "challenge.setStatus": "reviewer",
      "policy.view": "reviewer",
      "settings.view": "reviewer",
      "write.confirm": "customer",
    },
  );
  for (const action of Object.keys(ACTION_ROLES) as Array<keyof typeof ACTION_ROLES>) {
    const allowed = ACTION_ROLES[action].role === "reviewer" ? reviewer : customer;
    const refused = allowed === reviewer ? customer : reviewer;
    assert.equal(mayPerform(allowed, action), true, `${action} for ${allowed.role}`);
    assert.equal(mayPerform(refused, action), false, `${action} for ${refused.role}`);
  }
});

test("a customer sees only their own records and list; a reviewer sees everyone's", () => {
  assert.equal(canSeeRecord(customer, "customer-001"), true);
  assert.equal(canSeeRecord(customer, "customer-002"), false);
  assert.equal(canSeeRecord(reviewer, "customer-002"), true);
  assert.equal(listScope(customer), "customer-001");
  assert.equal(listScope(reviewer), null, "null: no filter, every customer's");
});
