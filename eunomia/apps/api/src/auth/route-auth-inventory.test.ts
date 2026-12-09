/**
 * Every route the API serves refuses a caller with no credentials, unless it
 * is on the short list below (E02, enterprise authentication, issue #3).
 *
 * Authentication is opted into route by route (a `preHandler` on each route),
 * so a new route written without one would be open to anyone. This test reads
 * the server's real route table and sends each route a request with no
 * Authorization header and no signature. Anything that does not answer 401
 * (not signed in) fails the test, naming the route.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryPlatformKeyStore } from "../platform/keys.js";
import { withTempDir } from "../shared/test-temp-dir.js";

/**
 * Routes that answer without a bearer token or platform key, and why.
 * Adding a route here is a security decision: say why in the comment.
 */
const OPEN_ROUTES: Record<string, string> = {
  "GET /health": "liveness probe for the container platform; says only that the process is up",
  "GET /ready": "readiness probe for the container platform; no customer data",
  "GET /v1/installation": "branding and settings the web app shows before sign-in",
  "POST /v1/alerts/langfuse":
    "webhook from Langfuse (the tracing service); checks its HMAC signature in the handler",
  "POST /v1/inbound/:channel":
    "messages from a chat channel; checks channel id, signature and timestamp in the handler",
};

/** Methods Fastify adds on its own: HEAD mirrors GET, OPTIONS answers browsers' CORS checks. */
const AUTOMATIC_METHODS = new Set(["HEAD", "OPTIONS"]);

/**
 * Turns Fastify's printed route tree into "METHOD /full/path" entries. Each
 * line is one path segment; its indent (4 characters a level) says which
 * line above it continues.
 */
function routesFromTree(tree: string): string[] {
  const stack: string[] = [];
  const routes: string[] = [];
  for (const line of tree.split("\n")) {
    const match = /^([│ ]*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line.replace(/\s+$/, ""));
    if (!match) continue;
    const depth = match[1].length / 4;
    stack.length = depth;
    stack.push(match[2]);
    if (match[3] === undefined) continue;
    const path = stack.join("");
    for (const method of match[3].split(", ")) {
      if (!AUTOMATIC_METHODS.has(method)) routes.push(`${method} ${path}`);
    }
  }
  return routes;
}

function concrete(path: string): string {
  return path.replace(/:[A-Za-z]+/g, "route-auth-check");
}

test("every route refuses a request with no credentials, except the listed open routes", async () => {
  await withTempDir("eunomia-route-auth-", async (dir) => {
    const app = buildApp({
      logger: false,
      // Developer tools on, so their routes are checked too.
      devTools: true,
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      // Stores injected, so the public API's routes exist without a database.
      publicApi: {
        keys: new MemoryPlatformKeyStore(),
        publicConversations: new MemoryPublicConversationStore(),
      },
    });
    try {
      await app.ready();
      const routes = routesFromTree(app.printRoutes({ commonPrefix: false })).filter(
        (route) => route !== "* undefined",
      );
      // A floor, so a parsing slip that finds no routes cannot pass as "all refused".
      assert.ok(routes.length >= 40, `expected at least 40 routes, found ${routes.length}`);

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
        if (response.statusCode !== 401) open.push(`${route} answered ${response.statusCode}`);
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
    } finally {
      await app.close();
    }
  });
});

test("the route tree parser reads nested paths and skips automatic methods", () => {
  const tree = [
    "├── /health (GET, HEAD)",
    "├── /v1/dev/experiments (GET, HEAD, POST)",
    "│   └── /:id (GET, HEAD)",
    "│       └── /runs (POST)",
    "│           ├── /:runId/sets (POST)",
    "│           └── /:runId/turns (POST)",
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
  ]);
});
