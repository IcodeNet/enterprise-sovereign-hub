/**
 * The Policy Studio route, GET /v1/dev/policy (E04, issue #5; doc 14,
 * section 5, item 5): who may read it, that it shows exactly what the code's
 * own tables say, and today's values pinned so a changed table is noticed.
 * Offline: no model, no database.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { withRouteTableApp } from "../auth/test-route-table.js";
import { ACTION_ROLES } from "../auth/permissions.js";
import { ANY_SIGNED_IN_ROUTES } from "../auth/role-routes.js";
import { evaluateIntentPolicy } from "../agent/action-policy.js";
import { getToolAuthorityRegistry } from "../agent/tool-authority-policy.js";
import { domainPack, installationSettings } from "../domain/domain-pack.js";
import { KNOWN_INTENTS } from "../domain/pack-shape.js";
import { OFFER_TTL_MS, RETRY_WINDOW_MS, STALE_SENDING_MS } from "../writes/service.js";
import { POLICY_STUDIO_ROUTE, policyStudioView, type PolicyStudioView } from "./dev-policy.js";

const CUSTOMER = { authorization: "Bearer demo-customer-001" };
const REVIEWER = { authorization: "Bearer demo-reviewer-001" };

/** The public API's routes, all on a runtime key today (doc 14, R8). */
const PUBLIC_ROUTES = [
  "POST /public/v1/conversations",
  "GET /public/v1/conversations/:id",
  "PUT /public/v1/conversations/:id/assignee",
  "PUT /public/v1/conversations/:id/finish",
  "POST /public/v1/conversations/:id/messages",
  "GET /public/v1/writes/:id",
  "POST /public/v1/writes/:id/confirm",
];

test("a customer is refused 403, a reviewer gets today's rules, with every rule set", async () => {
  await withRouteTableApp(async (app) => {
    const refused = await app.inject({ method: "GET", url: "/v1/dev/policy", headers: CUSTOMER });
    assert.equal(refused.statusCode, 403);
    assert.deepEqual(refused.json(), { error: "reviewer role required" });

    const none = await app.inject({ method: "GET", url: "/v1/dev/policy" });
    assert.equal(none.statusCode, 401);

    const allowed = await app.inject({ method: "GET", url: "/v1/dev/policy", headers: REVIEWER });
    assert.equal(allowed.statusCode, 200);
    const view = allowed.json() as PolicyStudioView;
    assert.deepEqual(Object.keys(view).sort(), [
      "domain",
      "installation",
      "r1IntentPolicy",
      "r2ToolAuthority",
      "r3Roles",
      "r5DomainPack",
      "r7CardTimeLimits",
      "r8PlatformKeys",
      "r9DevTools",
      "ruleSetFingerprints",
    ]);
    // R8 read from the server's own route table: every public route, with its scope.
    assert.deepEqual(
      view.r8PlatformKeys.routes.map((row) => row.route).sort(),
      [...PUBLIC_ROUTES].sort(),
    );
    assert.ok(view.r8PlatformKeys.routes.every((row) => row.scope === "runtime"));
    assert.equal(view.r9DevTools.enabled, true);
    assert.ok(view.r9DevTools.staffPageRoutes.includes(POLICY_STUDIO_ROUTE));
    // Each rule set's fingerprint (doc 14, item 2), made from the tables in this answer.
    assert.deepEqual(Object.keys(view.ruleSetFingerprints), ["R1", "R2", "R3", "R5", "R7", "R8"]);
    assert.deepEqual(
      view.ruleSetFingerprints,
      policyStudioView({ env: { EUNOMIA_INSTALLATION: "eunomia" } }).ruleSetFingerprints,
    );
  });
});

test("with developer tools off the route is still served for the staff page (/admin): a reviewer reads it, a customer is refused 403, nobody signed in 401", async () => {
  await withRouteTableApp(
    async (app) => {
      const reviewer = await app.inject({
        method: "GET",
        url: "/v1/dev/policy",
        headers: REVIEWER,
      });
      assert.equal(reviewer.statusCode, 200);
      const view = reviewer.json() as PolicyStudioView;
      // R9 says the switch is off, and that the staff page's routes do not depend on it.
      assert.equal(view.r9DevTools.enabled, false);
      assert.ok(view.r9DevTools.staffPageRoutes.includes(POLICY_STUDIO_ROUTE));

      const customer = await app.inject({
        method: "GET",
        url: "/v1/dev/policy",
        headers: CUSTOMER,
      });
      assert.equal(customer.statusCode, 403);
      assert.deepEqual(customer.json(), { error: "reviewer role required" });
      assert.equal((await app.inject({ method: "GET", url: "/v1/dev/policy" })).statusCode, 401);
    },
    { devTools: false },
  );
});

test("the answer is exactly what the code's own tables say", () => {
  const env = { EUNOMIA_INSTALLATION: "eunomia" };
  const view = policyStudioView({ env });
  const pack = domainPack(installationSettings(env).domain);

  assert.deepEqual(
    view.r1IntentPolicy.rows.slice(0, -1),
    KNOWN_INTENTS.map((intent) => evaluateIntentPolicy(intent)),
  );
  assert.deepEqual(
    view.r2ToolAuthority.rows,
    getToolAuthorityRegistry().map(
      ({ tool, action, allowedIntents, requiresReviewerApproval }) => ({
        tool,
        action,
        allowedIntents: [...allowedIntents],
        requiresReviewerApproval,
      }),
    ),
  );
  assert.deepEqual(
    view.r3Roles.actions,
    Object.entries(ACTION_ROLES).map(([action, { role, refusal }]) => ({ action, role, refusal })),
  );
  assert.deepEqual(
    view.r3Roles.anySignedInRoutes.map((row) => row.route),
    Object.keys(ANY_SIGNED_IN_ROUTES),
  );
  assert.deepEqual(view.r5DomainPack.intents, pack.intents);
  assert.equal(view.r5DomainPack.fallbackIntent, pack.fallbackIntent);
  assert.equal(view.r5DomainPack.features.goals, pack.features.goals);
  assert.deepEqual(view.r5DomainPack.dataReads, pack.dataReads?.reads ?? []);
  assert.deepEqual(view.r7CardTimeLimits, {
    offerMinutes: OFFER_TTL_MS / 60_000,
    unansweredSendSeconds: STALE_SENDING_MS / 1000,
    retryHours: RETRY_WINDOW_MS / 3_600_000,
  });
});

test("today's values (doc 14, section 1), pinned so a changed table shows up here", () => {
  const view = policyStudioView({ env: { EUNOMIA_INSTALLATION: "eunomia" } });
  const r1 = Object.fromEntries(view.r1IntentPolicy.rows.map((row) => [row.intent, row]));
  assert.equal(r1.advice.allowed, false);
  assert.equal(r1.unknown.allowed, false);
  assert.equal(r1.portfolio.approvalActionType, "portfolio_spread");
  assert.equal(r1.simulation.approvalActionType, "run_projection_simulation");
  assert.equal(r1.balance.allowed, true);
  const unlisted = view.r1IntentPolicy.rows.at(-1);
  assert.equal(unlisted?.intent, null);
  assert.equal(unlisted?.allowed, false);
  assert.equal(unlisted?.reason, "intent is outside the policy matrix");

  assert.equal(view.r2ToolAuthority.rows.length, 8);
  assert.deepEqual(view.r2ToolAuthority.unlistedTool, {
    allowed: false,
    reason: "tool <name> is not in the authority registry",
  });

  assert.deepEqual(
    view.r3Roles.actions.map((row) => `${row.action}:${row.role}`),
    [
      "approval.decide:reviewer",
      "challenge.setStatus:reviewer",
      "policy.view:reviewer",
      "write.confirm:customer",
    ],
  );
  assert.deepEqual(view.r3Roles.records, {
    customerSeesOwn: true,
    customerSeesOthers: false,
    reviewerSeesOthers: true,
    customerListIsOwnOnly: true,
    reviewerListIsEveryone: true,
  });

  assert.equal(view.domain, "savings");
  // None: a question outside the pack goes to `unknown`, which R1 refuses.
  assert.equal(view.r5DomainPack.fallbackIntent, null);
  assert.equal(view.r5DomainPack.features.goals, true);
  assert.deepEqual(view.r5DomainPack.dataReads, ["listAccounts", "listProducts"]);
  assert.deepEqual(view.r5DomainPack.writeTools, ["giveNotice"]);

  assert.deepEqual(view.r7CardTimeLimits, {
    offerMinutes: 15,
    unansweredSendSeconds: 30,
    retryHours: 24,
  });
  assert.deepEqual(view.r8PlatformKeys.scopes, ["runtime", "config"]);
  assert.equal(view.r8PlatformKeys.limitPerMinute, 600);
  assert.equal(view.r8PlatformKeys.limitFrom, "default");
  // 20 "developer tool" routes and the 2 signed-in routes served only while the
  // switch is on (traces, realtime stream). Since the staff page /admin (doc 23,
  // section 3, item 9), this one, the Settings panel (item 3) and the partner and
  // key list (item 4), all three reviewers only, are served with developer tools on or off;
  // so, since 24 December 2026 (the owner's decision), are the reviewer queue (item 5) and the
  // two decision routes its buttons call, also reviewers only.
  assert.equal(view.r9DevTools.developerRoutes.length, 22);
  assert.deepEqual(view.r9DevTools.staffPageRoutes, [
    "GET /v1/dev/policy",
    "GET /v1/dev/settings",
    "GET /v1/dev/partners",
    "GET /v1/dev/review-queue",
    "POST /v1/approvals/:approvalId/decision",
    "PATCH /v1/challenges/:challengeId/status",
  ]);
  for (const route of view.r9DevTools.staffPageRoutes) {
    assert.equal(view.r9DevTools.developerRoutes.includes(route), false, route);
  }
  assert.ok(view.r9DevTools.developerRoutes.includes("GET /v1/traces/:traceId"));
  assert.ok(view.r9DevTools.developerRoutes.includes("GET /v1/realtime/stream"));
});

test("a council installation shows its own pack; the switch and the key limit show how they were set", () => {
  const view = policyStudioView({
    env: {
      EUNOMIA_INSTALLATION: "brookfield",
      EUNOMIA_DEV_TOOLS: "on",
      NODE_ENV: "production",
      EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE: "120",
    },
  });
  assert.equal(view.domain, "councils");
  assert.equal(view.r5DomainPack.fallbackIntent, "faq");
  assert.equal(view.r5DomainPack.features.goals, false);
  assert.deepEqual(view.r5DomainPack.recordTools, ["getCouncilTaxBalance", "getBinDay"]);
  assert.deepEqual(view.r5DomainPack.dataReads, ["listRecentCollections"]);
  assert.deepEqual(view.r8PlatformKeys.routes, [], "no public API given: none listed");
  assert.equal(view.r8PlatformKeys.limitPerMinute, 120);
  assert.equal(view.r8PlatformKeys.limitFrom, "setting");
  assert.equal(view.r9DevTools.setting, "on");
  assert.equal(view.r9DevTools.nodeEnvIsProduction, true);
  assert.equal(view.r9DevTools.fromEnvironment, true);

  const unset = policyStudioView({ env: { EUNOMIA_DEV_TOOLS: "maybe", NODE_ENV: "production" } });
  assert.equal(unset.r9DevTools.setting, null, "any value but on or off is ignored");
  assert.equal(unset.r9DevTools.fromEnvironment, false);
});
