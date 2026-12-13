/**
 * Pins today's role rules (E04, policy engine, issue #5), from permissions.ts:
 * every role-limited action against every role, and who sees whose records.
 * This test documents the rules; it does not change them.
 *
 * The full inventory is in docs/industrialisation/14-e04-policy-inventory.md.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AuthenticatedUser } from "./identity.js";
import {
  ACTION_ROLES,
  canSeeRecord,
  listScope,
  mayPerform,
  type RoleLimitedAction,
} from "./permissions.js";

const customer: AuthenticatedUser = { customerId: "customer-001", tokenId: "t1", role: "customer" };
const reviewer: AuthenticatedUser = { customerId: "reviewer-001", tokenId: "t2", role: "reviewer" };

/** action → [customer may, reviewer may, the refusal the other role gets]. */
const TODAY: Record<RoleLimitedAction, [boolean, boolean, string]> = {
  "approval.decide": [false, true, "reviewer role required"],
  "challenge.setStatus": [false, true, "reviewer role required"],
  "write.confirm": [true, false, "only the customer can confirm their own request"],
};

test("role rules today: the table lists exactly these actions", () => {
  assert.deepEqual(Object.keys(ACTION_ROLES).sort(), Object.keys(TODAY).sort());
});

for (const [action, [customerMay, reviewerMay, refusal]] of Object.entries(TODAY) as Array<
  [RoleLimitedAction, [boolean, boolean, string]]
>) {
  test(`role rules today: ${action}`, () => {
    assert.equal(mayPerform(customer, action), customerMay, "customer");
    assert.equal(mayPerform(reviewer, action), reviewerMay, "reviewer");
    assert.equal(ACTION_ROLES[action].refusal, refusal);
  });
}

test("record rules today: own records for a customer, everyone's for a reviewer", () => {
  const rows: Array<[AuthenticatedUser, string, boolean]> = [
    [customer, "customer-001", true],
    [customer, "customer-002", false],
    [customer, "", false],
    [reviewer, "customer-001", true],
    [reviewer, "customer-002", true],
  ];
  for (const [user, owner, expected] of rows) {
    assert.equal(canSeeRecord(user, owner), expected, `${user.role} sees ${owner || "(empty)"}`);
  }
  assert.equal(listScope(customer), "customer-001");
  assert.equal(listScope(reviewer), null);
});

test("an action no role rule covers: refused by an error, not by a clean 403 (today's behaviour)", () => {
  /**
   * TODAY'S BEHAVIOUR, FLAGGED (docs/industrialisation/14-e04-policy-inventory.md,
   * gap G2). TypeScript stops a handler naming an action that is not in
   * ACTION_ROLES, so this cannot happen in compiled code. At run time the
   * lookup finds nothing and throws a TypeError, so the request fails with a
   * server error (500) instead of a 403 with a reason. It is refused, not
   * allowed, but not cleanly. The first fix PR makes it a plain refusal.
   */
  const missing = "account.close" as RoleLimitedAction;
  assert.throws(() => mayPerform(customer, missing), TypeError);
  assert.throws(() => mayPerform(reviewer, missing), TypeError);
});
