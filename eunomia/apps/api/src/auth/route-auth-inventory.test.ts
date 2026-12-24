/**
 * Every route the API serves refuses a caller with no credentials, unless it
 * is listed in OPEN_ROUTES in open-routes.ts (E02, enterprise authentication,
 * issue #3).
 *
 * Authentication is opted into route by route (a `preHandler` on each route),
 * so a new route written without one would be open to anyone. This test reads
 * the server's real route table and sends each route a request with no
 * Authorization header and no signature. Anything that does not answer 401
 * (not signed in) fails the test, naming the route.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { OPEN_ROUTES } from "./open-routes.js";
import { concrete, routesFromTree, withRouteTableApp } from "./test-route-table.js";

/**
 * The exact number of routes the server serves with these options. A new
 * route changes it on purpose: check that the route is protected (or listed
 * above), then update the number. A route that disappears shows up here too.
 */
// 50 since the Policy Studio's GET /v1/dev/policy (E04, issue #5); 51 since the Settings
// panel's GET /v1/dev/settings (E09, doc 23, item 3); 52 since the partner and key list's
// GET /v1/dev/partners (E09, doc 23, item 4); 53 since the reviewer queue's
// GET /v1/dev/review-queue (E09, doc 23, item 5). All four reviewer only, behind a role
// check, and served with developer tools on or off for the staff page /admin (item 9; the
// queue since 24 December 2026). These options switch developer tools on.
const EXPECTED_ROUTE_COUNT = 53;

test("every route refuses a request with no credentials, except the listed open routes", async () => {
  await withRouteTableApp(async (app, routes) => {
    assert.equal(
      routes.length,
      EXPECTED_ROUTE_COUNT,
      `the server serves ${routes.length} routes, not ${EXPECTED_ROUTE_COUNT}: check any new route is protected, then update EXPECTED_ROUTE_COUNT`,
    );

    const open: string[] = [];
    for (const route of routes) {
      if (route in OPEN_ROUTES) continue;
      const [method, path] = route.split(" ") as [string, string];
      const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
      const response = await app.inject({
        method: method as "GET",
        url: concrete(path),
        ...(hasBody ? { payload: {}, headers: { "content-type": "application/json" } } : {}),
      });
      if (response.statusCode === 400) {
        // Fastify checks a body against its schema before the preHandler runs.
        open.push(
          `${route} answered 400 before checking who is calling (a body schema runs first; check sign-in in onRequest for this route)`,
        );
      } else if (response.statusCode !== 401) {
        open.push(`${route} answered ${response.statusCode}`);
      }
    }
    assert.deepEqual(
      open,
      [],
      "routes that answer without credentials; add authentication, or list them in OPEN_ROUTES with the reason",
    );

    // Every listed open route still exists, so the list cannot keep stale entries.
    for (const route of Object.keys(OPEN_ROUTES)) {
      assert.ok(
        routes.includes(route),
        `OPEN_ROUTES lists ${route}, which the server no longer serves`,
      );
    }
  });
});

test("the route tree parser reads nested paths and skips only the routes Fastify adds itself", () => {
  const tree = [
    "├── /health (GET, HEAD)",
    "├── /v1/dev/experiments (GET, HEAD, POST)",
    "│   └── /:id (GET, HEAD)",
    "│       └── /runs (POST)",
    "│           ├── /:runId/sets (POST)",
    "│           └── /:runId/turns (POST)",
    "├── /v1/head-only (HEAD)",
    "├── /v1/preflight (OPTIONS)",
    "└── * (OPTIONS)",
  ].join("\n");
  assert.deepEqual(routesFromTree(tree), [
    "GET /health",
    "GET /v1/dev/experiments",
    "POST /v1/dev/experiments",
    "GET /v1/dev/experiments/:id",
    "POST /v1/dev/experiments/:id/runs",
    "POST /v1/dev/experiments/:id/runs/:runId/sets",
    "POST /v1/dev/experiments/:id/runs/:runId/turns",
    "HEAD /v1/head-only",
    "OPTIONS /v1/preflight",
  ]);
});

test("the route tree parser fails on a line it cannot read", () => {
  assert.throws(
    () => routesFromTree("├── /health (GET, HEAD)\n├─ /changed-shape (GET)"),
    /cannot read this line of the route tree/,
  );
});
