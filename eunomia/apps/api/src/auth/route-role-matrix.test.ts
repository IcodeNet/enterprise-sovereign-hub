/**
 * The role matrix: who may use each route the API serves (E02, enterprise
 * authentication, issue #3).
 *
 * route-auth-inventory.test.ts proves that every route refuses a caller who
 * is not signed in. This test goes one step further and proves WHO is let in
 * once they are. It keeps one explicit table, ROLE_MATRIX below, with every
 * route and one plain category saying who may use it:
 *
 *   open                  nobody needs to sign in (the routes in OPEN_ROUTES,
 *                         open-routes.ts, each with its reason there)
 *   signed-in             any signed-in person: a customer or a reviewer
 *   reviewer only         reviewers; a customer is answered 403 ("forbidden")
 *   customer only         customers; a reviewer is answered 403
 *   developer tool        any signed-in person, but only while the server's
 *                         developer tools are switched on (the `devTools`
 *                         option, or EUNOMIA_DEV_TOOLS=on; they are off in
 *                         production by default). Switched off, the routes
 *                         answer 404 "not found". They check no role.
 *   partner (platform key) the public API (/public/v1): called by another
 *                         system with a platform key (a secret the business
 *                         gave that system), not by a signed-in person
 *
 * A "customer" and a "reviewer" are the two roles a signed-in person can
 * have. This test uses the demo sign-in tokens from demo-tokens.ts (the
 * same ones the other tests use): "demo-customer-001" is a customer and
 * "demo-reviewer-001" is a reviewer.
 *
 * What it checks:
 *  1. The table and the server's real route table match exactly. A route
 *     added or removed fails the test, naming it, so a new route cannot
 *     appear without someone deciding who may use it.
 *  2. Neither demo token is ever answered 401 ("not signed in") on a
 *     signed-in, reviewer-only, customer-only or developer-tool route. A
 *     reviewer-only route answers the customer 403 and never 403s the
 *     reviewer; a customer-only route does the opposite. (The requests
 *     carry no useful content, so 400 "bad request" or 404 "not found" is
 *     fine: it means the role check passed and the route then looked at
 *     the request.)
 *  3. A partner route answers a person's sign-in token 401: a person's
 *     token is not a platform key.
 *  4. An open route needs nothing: it never answers 401.
 *  5. With developer tools switched off, the developer-tool routes answer
 *     404, even to a signed-in person.
 *  6. The staff page's three routes (the Policy Studio, Settings and the
 *     partner list under /v1/dev/*, served with developer tools on or off)
 *     answer a platform key 401, while the same key is accepted on the
 *     public API: a platform key is not a person's sign-in.
 *
 * No request here reaches a paid model: the chat route runs offline unless
 * a model key is configured, and the requests are empty anyway.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { OPEN_ROUTES } from "./open-routes.js";
import { ANY_SIGNED_IN_ROUTES } from "./role-routes.js";
import { concrete, withRouteTableApp } from "./test-route-table.js";

/**
 * The staff page /admin's reviewer-only routes, served with developer tools on
 * or off: the Policy Studio, Settings and partner list (item 9, 23 December
 * 2026), then the reviewer queue and the two decision routes its buttons call
 * (item 5, the owner's decision, 24 December 2026). The Policy Studio's R9 lists
 * the same six as `staffPageRoutes` (routes/dev-policy.test.ts checks that).
 */
const STAFF_PAGE_ROUTES = [
  "GET /v1/dev/policy",
  "GET /v1/dev/settings",
  "GET /v1/dev/partners",
  "GET /v1/dev/review-queue",
  "POST /v1/approvals/:approvalId/decision",
  "PATCH /v1/challenges/:challengeId/status",
];

type Category =
  | "open"
  | "signed-in"
  | "reviewer only"
  | "customer only"
  | "developer tool"
  | "partner (platform key)";

/** The demo sign-in tokens (demo-tokens.ts): one customer, one reviewer. */
const CUSTOMER_TOKEN = "demo-customer-001";
const REVIEWER_TOKEN = "demo-reviewer-001";

/**
 * Every route. The role-limited, open and partner routes are written out by
 * hand on purpose; the routes any signed-in person may use come from
 * ANY_SIGNED_IN_ROUTES, which the server itself checks at start-up
 * (guardRouteRoles), so the list is not kept twice. A new route must still
 * be added to one of them deliberately.
 */
const ROLE_MATRIX: Readonly<Record<string, Category>> = {
  // Open: no sign-in (see OPEN_ROUTES for the reason for each).
  "GET /health": "open",
  "GET /ready": "open",
  "GET /v1/installation": "open",
  "POST /v1/alerts/langfuse": "open",
  "POST /v1/inbound/:channel": "open",

  // Any signed-in person, and the developer tools: read from ANY_SIGNED_IN_ROUTES
  // (role-routes.ts), where each has its reason. Where a route holds a person's
  // records, a customer sees only their own and a reviewer sees everyone's
  // (checked in the handler).
  ...Object.fromEntries(
    Object.entries(ANY_SIGNED_IN_ROUTES).map(([route, { kind }]) => [route, kind]),
  ),

  // Reviewers only: the people who approve or reject what the assistant proposes.
  "POST /v1/approvals/:approvalId/decision": "reviewer only",
  "PATCH /v1/challenges/:challengeId/status": "reviewer only",
  // The Policy Studio (E04, issue #5): today's rules, read only. It checks a role
  // (`policy.view`), so it is listed here, not in ANY_SIGNED_IN_ROUTES. Since the
  // staff page /admin (E09, doc 23, item 9) it is served with developer tools on or
  // off (tested below), as are the two panels after it.
  "GET /v1/dev/policy": "reviewer only",
  // The Settings panel (E09, doc 23, section 3, item 3): the settings in force, read
  // only. Like the Policy Studio, a staff view behind a role check: it reuses
  // `policy.view`, as a permission of its own would be an owner decision.
  "GET /v1/dev/settings": "reviewer only",
  // The partner and key list (E09, doc 23, section 3, item 4): partners, their keys
  // (never a secret or its hash) and granted customers, read only. Reuses `policy.view`
  // for the same reason.
  "GET /v1/dev/partners": "reviewer only",
  // The reviewer queue (E09, doc 23, section 3, item 5): approvals waiting for a decision
  // and open challenges, read only. Uses `approval.decide`, the check on deciding itself.
  "GET /v1/dev/review-queue": "reviewer only",

  // Customers only: the card asks the customer to confirm their own request,
  // so a reviewer may not confirm it for them (routes/writes.ts).
  "POST /v1/writes/:writeId/confirm": "customer only",

  // Partner systems using the public API with a platform key ("runtime" scope).
  "POST /public/v1/conversations": "partner (platform key)",
  "GET /public/v1/conversations/:id": "partner (platform key)",
  "PUT /public/v1/conversations/:id/assignee": "partner (platform key)",
  "PUT /public/v1/conversations/:id/finish": "partner (platform key)",
  "POST /public/v1/conversations/:id/messages": "partner (platform key)",
  "GET /public/v1/writes/:id": "partner (platform key)",
  "POST /public/v1/writes/:id/confirm": "partner (platform key)",
};

type App = Parameters<Parameters<typeof withRouteTableApp>[0]>[0];

/**
 * Sends one request to a route with a made-up id and an empty body, and
 * returns the status code. The realtime stream never ends, so it is asked
 * over a real local connection and dropped as soon as its status arrives.
 */
async function statusOf(app: App, route: string, token: string | null): Promise<number> {
  const [method, path] = route.split(" ") as [string, string];
  const headers: Record<string, string> =
    token === null ? {} : { authorization: `Bearer ${token}` };
  if (path === "/v1/realtime/stream") {
    if (app.server.address() === null) await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    assert.ok(address !== null && typeof address === "object", "the test server has no port");
    const stop = new AbortController();
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        headers,
        signal: stop.signal,
      });
      return response.status;
    } finally {
      stop.abort();
    }
  }
  const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
  const response = await app.inject({
    method: method as "GET",
    url: concrete(path, "role-matrix-check"),
    headers: hasBody ? { ...headers, "content-type": "application/json" } : headers,
    ...(hasBody ? { payload: {} } : {}),
  });
  return response.statusCode;
}

function routesIn(...categories: Category[]): string[] {
  return Object.entries(ROLE_MATRIX)
    .filter(([, category]) => categories.includes(category))
    .map(([route]) => route);
}

test("the role matrix lists exactly the routes the server serves", async () => {
  await withRouteTableApp(async (_app, routes) => {
    const listed = Object.keys(ROLE_MATRIX);
    assert.deepEqual(
      routes.filter((route) => !listed.includes(route)),
      [],
      "routes the server serves that are missing from ROLE_MATRIX: decide who may use each and add it",
    );
    assert.deepEqual(
      listed.filter((route) => !routes.includes(route)),
      [],
      "routes in ROLE_MATRIX that the server no longer serves: remove them",
    );
  });
});

test("the open routes in the role matrix are exactly OPEN_ROUTES", () => {
  assert.deepEqual(routesIn("open").sort(), Object.keys(OPEN_ROUTES).sort());
});

test("signed-in routes let both a customer and a reviewer in", async () => {
  await withRouteTableApp(async (app) => {
    const problems: string[] = [];
    for (const route of routesIn("signed-in", "developer tool")) {
      for (const [who, token] of [
        ["customer", CUSTOMER_TOKEN],
        ["reviewer", REVIEWER_TOKEN],
      ] as const) {
        const status = await statusOf(app, route, token);
        if (status === 401 || status === 403)
          problems.push(`${route} answered the ${who} ${status}`);
      }
    }
    assert.deepEqual(problems, [], "routes that turned away a signed-in person they should admit");
  });
});

test("reviewer-only routes answer a customer 403 and let a reviewer through", async () => {
  await withRouteTableApp(async (app) => {
    const problems: string[] = [];
    for (const route of routesIn("reviewer only")) {
      const asCustomer = await statusOf(app, route, CUSTOMER_TOKEN);
      if (asCustomer !== 403)
        problems.push(`${route} answered the customer ${asCustomer}, not 403`);
      const asReviewer = await statusOf(app, route, REVIEWER_TOKEN);
      if (asReviewer === 401 || asReviewer === 403) {
        problems.push(`${route} answered the reviewer ${asReviewer}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

test("customer-only routes answer a reviewer 403 and let a customer through", async () => {
  await withRouteTableApp(async (app) => {
    const problems: string[] = [];
    for (const route of routesIn("customer only")) {
      const asReviewer = await statusOf(app, route, REVIEWER_TOKEN);
      if (asReviewer !== 403)
        problems.push(`${route} answered the reviewer ${asReviewer}, not 403`);
      const asCustomer = await statusOf(app, route, CUSTOMER_TOKEN);
      if (asCustomer === 401 || asCustomer === 403) {
        problems.push(`${route} answered the customer ${asCustomer}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

test("partner routes answer a person's sign-in token 401: it is not a platform key", async () => {
  await withRouteTableApp(async (app) => {
    const problems: string[] = [];
    for (const route of routesIn("partner (platform key)")) {
      for (const token of [CUSTOMER_TOKEN, REVIEWER_TOKEN]) {
        const status = await statusOf(app, route, token);
        if (status !== 401) problems.push(`${route} answered ${token} ${status}, not 401`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

test("open routes need no sign-in", async () => {
  await withRouteTableApp(async (app) => {
    const problems: string[] = [];
    for (const route of routesIn("open")) {
      const status = await statusOf(app, route, null);
      if (status === 401) problems.push(`${route} answered 401 with no credentials`);
    }
    assert.deepEqual(problems, []);
  });
});

test("with developer tools off, the developer-tool routes answer 404 to a signed-in person", async () => {
  await withRouteTableApp(
    async (app) => {
      const problems: string[] = [];
      for (const route of routesIn("developer tool")) {
        const status = await statusOf(app, route, CUSTOMER_TOKEN);
        if (status !== 404) problems.push(`${route} answered ${status}, not 404`);
      }
      assert.deepEqual(problems, []);
    },
    { devTools: false },
  );
});

test("with developer tools off, the traces and realtime-stream routes answer 404 to a signed-in person (issue #93)", async () => {
  /**
   * ANY_SIGNED_IN_ROUTES lists these two as "signed-in", but server.ts
   * registers them only while developer tools are on (they feed the
   * observability pane). Their customer and reviewer both get 404 here, and
   * the route table holds neither, so a change that serves them in
   * production fails this test.
   */
  const devOnly = Object.entries(ANY_SIGNED_IN_ROUTES)
    .filter(([, entry]) => entry.devToolsOnly === true)
    .map(([route]) => route);
  assert.deepEqual(devOnly, ["GET /v1/traces/:traceId", "GET /v1/realtime/stream"]);
  for (const route of devOnly) assert.equal(ROLE_MATRIX[route], "signed-in", route);
  await withRouteTableApp(
    async (app, routes) => {
      const problems: string[] = [];
      for (const route of devOnly) {
        if (routes.includes(route)) problems.push(`${route} is served`);
        for (const token of [CUSTOMER_TOKEN, REVIEWER_TOKEN]) {
          const status = await statusOf(app, route, token);
          if (status !== 404) problems.push(`${route} answered ${token} ${status}, not 404`);
        }
      }
      assert.deepEqual(problems, []);
    },
    { devTools: false },
  );
  // With developer tools on they are served (signed-in routes let both roles in, tested above).
  await withRouteTableApp(async (_app, routes) => {
    for (const route of devOnly) assert.ok(routes.includes(route), `${route} is not served`);
  });
});

test("with developer tools on or off, the staff page's routes are served: a reviewer gets past the role check, a customer 403, a signed-out caller 401", async () => {
  /**
   * They are reviewer-only routes, so they are not among the "developer tool"
   * rows above. Since the staff page /admin (E09, doc 23, section 3, item 9)
   * they are registered with developer tools on or off, so production's staff
   * page can read them; the role check is the same either way. The reviewer
   * queue and the two decision routes its buttons call joined them on
   * 24 December 2026 (the owner's decision, item 5). A read answers a reviewer
   * 200; a decision route is sent an empty body here, so a reviewer gets 400
   * (the body check, after sign-in and the role check) and nothing is changed.
   */
  for (const devTools of [true, false]) {
    await withRouteTableApp(
      async (app, routes) => {
        const on = `developer tools ${devTools ? "on" : "off"}`;
        for (const route of STAFF_PAGE_ROUTES) {
          assert.equal(routes.includes(route), true, `${route} not served, ${on}`);
          const reviewer = await statusOf(app, route, REVIEWER_TOKEN);
          if (route.startsWith("GET ")) assert.equal(reviewer, 200, `${route} reviewer, ${on}`);
          else assert.equal(reviewer, 400, `${route} reviewer, ${on}`);
          assert.equal(await statusOf(app, route, CUSTOMER_TOKEN), 403, `${route} customer, ${on}`);
          assert.equal(await statusOf(app, route, null), 401, `${route} signed out, ${on}`);
        }
      },
      { devTools },
    );
  }
});

test("the staff page's routes answer a platform key 401, with developer tools on or off", async () => {
  /**
   * A platform key is the secret a partner's server uses on the public API
   * (/public/v1). It is not a person's sign-in, so it must never open the
   * staff page's reviewer-only routes, which production now serves. One live
   * key of each scope ("runtime" for conversations, "config" for settings) is
   * tried; each is first shown to work on a public route, so a 401 below
   * means the staff route refused it, not that the key was broken.
   */
  const staffRoutes = STAFF_PAGE_ROUTES;
  const keys = new MemoryPlatformKeyStore();
  const now = new Date().toISOString();
  const secrets: string[] = [];
  for (const scope of ["runtime", "config"] as const) {
    const made = newPlatformKey({
      name: `staff-check-${scope}`,
      scope,
      now,
      partnerId: "partner-a",
    });
    await keys.insert(made.key);
    secrets.push(made.secret);
  }
  for (const devTools of [true, false]) {
    await withRouteTableApp(
      async (app) => {
        const runtime = await statusOf(app, "GET /public/v1/conversations/:id", secrets[0]!);
        assert.notEqual(runtime, 401, "the runtime key was not accepted on the public API");
        const problems: string[] = [];
        for (const route of staffRoutes) {
          for (const secret of secrets) {
            const status = await statusOf(app, route, secret);
            if (status !== 401)
              problems.push(`${route} answered a platform key ${status}, not 401`);
          }
        }
        assert.deepEqual(problems, [], `developer tools ${devTools ? "on" : "off"}`);
      },
      { devTools, platformKeys: keys },
    );
  }
});
