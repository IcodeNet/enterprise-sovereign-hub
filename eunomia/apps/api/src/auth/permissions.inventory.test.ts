/**
 * Pins today's role rules (E04, policy engine, issue #5), from permissions.ts:
 * every role-limited action against every role, and who sees whose records.
 * This test documents the rules; the last three pin the G2 fix (an unknown
 * action is refused cleanly) and issue #93 (a route step naming one stops
 * the start).
 *
 * The full inventory is in docs/industrialisation/14-e04-policy-inventory.md.
 */
import assert from "node:assert/strict";
import test from "node:test";
import Fastify, { type FastifyRequest } from "fastify";
import type { AuthenticatedUser } from "./identity.js";
import {
  ACTION_ROLES,
  allowedOrRefused,
  canSeeRecord,
  listScope,
  mayPerform,
  roleCheck,
  UNKNOWN_ACTION_REFUSAL,
  type RoleLimitedAction,
} from "./permissions.js";
import { markSignInCheck } from "./sign-in-check.js";

const customer: AuthenticatedUser = { customerId: "customer-001", tokenId: "t1", role: "customer" };
const reviewer: AuthenticatedUser = { customerId: "reviewer-001", tokenId: "t2", role: "reviewer" };

/** action → [customer may, reviewer may, the refusal the other role gets]. */
const TODAY: Record<RoleLimitedAction, [boolean, boolean, string]> = {
  "approval.decide": [false, true, "reviewer role required"],
  "challenge.setStatus": [false, true, "reviewer role required"],
  // Added with the read-only Policy Studio (doc 14, section 5, item 5): reading today's rules.
  "policy.view": [false, true, "reviewer role required"],
  // Added with the read-only Settings panel (doc 23, section 3, item 3): reading the settings in force.
  "settings.view": [false, true, "reviewer role required"],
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

test("an action no role rule covers: refused cleanly, never an error (gap G2 closed)", () => {
  /**
   * Deny by default (docs/industrialisation/14-e04-policy-inventory.md, gap
   * G2, closed). TypeScript stops a handler naming an action that is not in
   * ACTION_ROLES; a cast or plain JavaScript can still pass one. It used to
   * throw a TypeError (a 500); now it is refused like any other role refusal.
   * Names every object inherits ("toString", "constructor") are not rules.
   */
  for (const name of ["account.close", "toString", "constructor", "__proto__", ""]) {
    const missing = name as RoleLimitedAction;
    assert.equal(mayPerform(customer, missing), false, `customer: ${JSON.stringify(name)}`);
    assert.equal(mayPerform(reviewer, missing), false, `reviewer: ${JSON.stringify(name)}`);
  }
});

test("an action no role rule covers: a handler's own check answers 403 with the same shape as other refusals", async () => {
  const app = Fastify({ logger: false });
  const signIn = markSignInCheck(async (request: FastifyRequest) => {
    request.user = reviewer;
  });
  app.post("/v1/untyped", { preHandler: signIn }, async (request, reply) => {
    if (!allowedOrRefused(request, reply, "account.close" as RoleLimitedAction)) return reply;
    return { ok: true };
  });
  app.post("/v1/known", { preHandler: [signIn, roleCheck("write.confirm")] }, async () => ({
    ok: true,
  }));
  const untyped = await app.inject({ method: "POST", url: "/v1/untyped" });
  assert.equal(untyped.statusCode, 403);
  assert.deepEqual(untyped.json(), { error: UNKNOWN_ACTION_REFUSAL });
  const known = await app.inject({ method: "POST", url: "/v1/known" });
  assert.equal(known.statusCode, 403);
  assert.deepEqual(known.json(), { error: "only the customer can confirm their own request" });
  await app.close();
});

test("a route step naming an action no role rule covers stops the start with a plain message (issue #93)", () => {
  /**
   * Routes are declared while the server starts, so roleCheck refuses an
   * unlisted action there, instead of making a route that answers 403 to
   * everyone with only "request completed 403" in the log.
   */
  for (const name of ["account.close", "toString", "constructor", "__proto__", ""]) {
    assert.throws(
      () => roleCheck(name as RoleLimitedAction),
      (error: unknown) =>
        error instanceof Error &&
        error.message.startsWith(
          `roleCheck(${JSON.stringify(name)}) names an action no role rule covers`,
        ) &&
        error.message.includes("ACTION_ROLES in apps/api/src/auth/permissions.ts"),
      JSON.stringify(name),
    );
  }
  for (const action of Object.keys(ACTION_ROLES) as RoleLimitedAction[]) {
    assert.equal(typeof roleCheck(action), "function", action);
  }
});
