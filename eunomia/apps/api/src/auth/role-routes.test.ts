/**
 * The start-up role guard (E04, policy engine, issue #5, gap G2 in
 * docs/industrialisation/14-e04-policy-inventory.md): a route a person signs
 * in to must name a role check or be listed in ANY_SIGNED_IN_ROUTES with its
 * reason, or the server refuses to start.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { authenticateRequest } from "./auth.js";
import { OPEN_ROUTES } from "./open-routes.js";
import { roleCheck } from "./permissions.js";
import { ANY_SIGNED_IN_ROUTES, guardRouteRoles } from "./role-routes.js";
import { markPlatformKeyCheck, markSignInCheck } from "./sign-in-check.js";
import { buildApp } from "../server.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";

const signIn = markSignInCheck(async () => undefined);
const platformKey = markPlatformKeyCheck(async () => undefined);
const FORGOT = /GET \/v1\/forgot-its-role lets anyone signed in through without a role check/;

test("a signed-in route with no role check, and not listed, stops the server from being built", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  assert.throws(
    () => app.get("/v1/forgot-its-role", { preHandler: signIn }, async () => ({})),
    FORGOT,
  );
  await app.close();
});

test("a role check after the sign-in check, or a listed route, is accepted", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  app.post("/v1/decide", { preHandler: [signIn, roleCheck("approval.decide")] }, async () => ({}));
  app.get("/v1/goal", { preHandler: signIn }, async () => ({}));
  await app.ready();
  await app.close();
});

test("a role check before the sign-in check is refused", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  assert.throws(
    () =>
      app.post(
        "/v1/backwards",
        { preHandler: [roleCheck("approval.decide"), signIn] },
        async () => ({}),
      ),
    /POST \/v1\/backwards checks the role before the sign-in check/,
  );
  await app.close();
});

test("a listed route that also has a role check is refused, so the two cannot disagree", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  assert.throws(
    () =>
      app.get("/v1/goal", { preHandler: [signIn, roleCheck("write.confirm")] }, async () => ({})),
    /GET \/v1\/goal has a role check but is also listed in ANY_SIGNED_IN_ROUTES/,
  );
  await app.close();
});

test("a wrapped copy of a role check does not count", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  const check = roleCheck("approval.decide");
  const wrapped = check.bind(app);
  assert.throws(
    () => app.post("/v1/wrapped", { preHandler: [signIn, wrapped] }, async () => ({})),
    /POST \/v1\/wrapped lets anyone signed in through without a role check/,
  );
  await app.close();
});

test("routes registered inside plugins are covered too", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  void app.register(async (scope) => {
    scope.get("/v1/forgot-its-role", { preHandler: [signIn] }, async () => ({}));
  });
  await assert.rejects(async () => {
    await app.ready();
  }, FORGOT);
  await app.close();
});

test("platform-key routes and routes with no sign-in check are not the role guard's business", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  // Partner systems have a key, not a role; the sign-in guard (open-routes.ts) handles the rest.
  app.get("/public/v1/anything", { preHandler: platformKey }, async () => ({}));
  app.get("/health", async () => ({}));
  await app.ready();
  await app.close();
});

test("a listed GET's HEAD is accepted; an unlisted one is refused", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  app.get("/v1/goal", { preHandler: signIn }, async () => ({}));
  assert.throws(
    () => app.head("/v1/forgot-its-role", { preHandler: signIn }, async () => ({})),
    /HEAD \/v1\/forgot-its-role lets anyone signed in through/,
  );
  await app.ready();
  await app.close();
});

test("a platform-key check is accepted only on the public API's paths (issue #93)", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  const OUTSIDE =
    /uses a platform-key check outside \/public\/v1: platform keys are for the public API only/;
  // Outside /public/v1 the mark is no way round the role rule, with or without a person's check.
  for (const url of [
    "/test-only/boom",
    "/v1/goal",
    "/public/v1evil",
    "/public",
    "/v1/public/v1/x",
  ]) {
    assert.throws(() => app.get(url, { preHandler: platformKey }, async () => ({})), OUTSIDE, url);
  }
  assert.throws(
    () => app.get("/v1/forgot-its-role", { preHandler: [platformKey, signIn] }, async () => ({})),
    OUTSIDE,
  );
  // Under /public/v1, written out or given as a plugin prefix as routes/public-api.ts does.
  app.get("/public/v1", { preHandler: platformKey }, async () => ({}));
  app.post("/public/v1/conversations", { preHandler: platformKey }, async () => ({}));
  void app.register(
    async (scope) => {
      scope.get("/writes/:id", { preHandler: platformKey }, async () => ({}));
    },
    { prefix: "/public/v1" },
  );
  await app.ready();
  await app.close();
});

test("a HEAD route written by hand on a listed GET path is refused (issue #93)", async () => {
  const HEAD_GOAL = /HEAD \/v1\/goal lets anyone signed in through without a role check/;
  // Written before its GET: Fastify then adds no HEAD of its own.
  const before = Fastify({ logger: false });
  guardRouteRoles(before);
  assert.throws(() => before.head("/v1/goal", { preHandler: signIn }, async () => ({})), HEAD_GOAL);
  await before.close();
  // Written after its GET, even straight after it and with the same steps.
  const after = Fastify({ logger: false });
  guardRouteRoles(after);
  after.get("/v1/goal", { preHandler: signIn }, async () => ({}));
  assert.throws(() => after.head("/v1/goal", { preHandler: signIn }, async () => ({})), HEAD_GOAL);
  await after.close();
  // Named beside GET in one route: the HEAD is written by hand there too.
  const both = Fastify({ logger: false });
  guardRouteRoles(both);
  assert.throws(
    () =>
      both.route({
        method: ["GET", "HEAD"],
        url: "/v1/goal",
        preHandler: signIn,
        handler: async () => ({}),
      }),
    HEAD_GOAL,
  );
  await both.close();
  // A table that lists the HEAD itself accepts it; so does a role check.
  const listed = Fastify({ logger: false });
  guardRouteRoles(listed, {
    "HEAD /v1/ping": { kind: "signed-in", reason: "a test entry naming a hand-written HEAD route" },
  });
  listed.head("/v1/ping", { preHandler: signIn }, async () => ({}));
  listed.head(
    "/v1/decide",
    { preHandler: [signIn, roleCheck("approval.decide")] },
    async () => ({}),
  );
  await listed.ready();
  await listed.close();
});

test("a listed path with a host or other constraint is refused; a role-checked one is not (issue #93)", async () => {
  const app = Fastify({ logger: false });
  guardRouteRoles(app);
  assert.throws(
    () =>
      app.get(
        "/v1/goal",
        { preHandler: signIn, constraints: { host: "admin.example.test" } },
        async () => ({}),
      ),
    /GET \/v1\/goal is listed in ANY_SIGNED_IN_ROUTES but also declares a constraint \(host\)/,
  );
  assert.throws(
    () =>
      app.post(
        "/v1/chat",
        { preHandler: signIn, constraints: { version: "2.0.0" } },
        async () => ({}),
      ),
    /POST \/v1\/chat is listed in ANY_SIGNED_IN_ROUTES but also declares a constraint \(version\)/,
  );
  app.post(
    "/v1/decide",
    {
      preHandler: [signIn, roleCheck("approval.decide")],
      constraints: { host: "admin.example.test" },
    },
    async () => ({}),
  );
  // No constraint, or an empty set of them, is the plain listed route.
  app.get("/v1/goal", { preHandler: signIn, constraints: {} }, async () => ({}));
  await app.ready();
  await app.close();
});

test("the table holds no open route, and every entry has a reason", () => {
  for (const [route, { reason }] of Object.entries(ANY_SIGNED_IN_ROUTES)) {
    assert.ok(!(route in OPEN_ROUTES), `${route} is open, not signed in`);
    assert.ok(reason.trim().length > 20, `${route} needs a reason in plain words`);
  }
  assert.ok(Object.isFrozen(ANY_SIGNED_IN_ROUTES), "the table cannot be widened while running");
});

/** Builds the real server the way the route tests do, with files in a throwaway folder. */
async function withBuiltApp(run: (app: ReturnType<typeof buildApp>) => Promise<void>) {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-role-guard-", async (dir) => {
      const app = buildApp({
        logger: false,
        devTools: true,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        await run(app);
      } finally {
        await app.close();
      }
    }),
  );
}

test("the server buildApp makes starts with every real route, and refuses a fake one with no role check", async () => {
  await withBuiltApp(async (app) => {
    // Every real route passed the guard while buildApp registered it.
    assert.throws(
      () => app.get("/v1/forgot-its-role", { preHandler: authenticateRequest }, async () => ({})),
      FORGOT,
    );
    // A platform-key check outside /public/v1 is refused by the real server too (issue #93).
    assert.throws(
      () => app.get("/test-only/boom", { preHandler: platformKey }, async () => ({})),
      /uses a platform-key check outside \/public\/v1/,
    );
    // Inside a plugin the same mistake stops the start (ready), with the same plain message.
    void app.register(async (scope) => {
      scope.get("/v1/forgot-its-role", { preHandler: authenticateRequest }, async () => ({}));
    });
    await assert.rejects(async () => {
      await app.ready();
    }, FORGOT);
  });
});
