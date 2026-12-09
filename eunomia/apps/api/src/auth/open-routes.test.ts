import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { guardRouteSignIn } from "./open-routes.js";
import { markSignInCheck } from "./sign-in-check.js";

const signIn = markSignInCheck(async () => undefined);
/** A preHandler that does something other than sign-in (no mark). */
const idempotencyOnly = async () => undefined;

test("a route with no sign-in check stops the server from being built", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  assert.throws(
    () => app.get("/v1/forgot-its-check", async () => ({ ok: true })),
    /GET \/v1\/forgot-its-check has no sign-in check/,
  );
  await app.close();
});

test("routes with a sign-in check, and the listed open routes, are accepted", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  app.get("/v1/goal", { preHandler: signIn }, async () => ({ ok: true }));
  app.post("/v1/chat", { preHandler: [signIn] }, async () => ({ ok: true }));
  app.get("/health", async () => ({ status: "ok" }));
  await app.register(
    async (scope) => {
      scope.get("/conversations/:id", { preHandler: signIn }, async () => ({}));
    },
    { prefix: "/public/v1" },
  );
  await app.ready();
  assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
  await app.close();
});

test("the guard also covers routes registered inside plugins", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  void app.register(async (scope) => {
    scope.post("/v1/hidden-in-a-plugin", async () => ({}));
  });
  await assert.rejects(async () => {
    await app.ready();
  }, /POST \/v1\/hidden-in-a-plugin has no sign-in check/);
  await app.close();
});

test("an empty preHandler list does not count as a sign-in check", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  assert.throws(
    () => app.get("/v1/empty", { preHandler: [] }, async () => ({})),
    /has no sign-in check/,
  );
  await app.close();
});

test("an open route registered inside a scoped plugin is matched by its full path", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  await app.register(async (scope) => {
    scope.post("/v1/alerts/langfuse", async () => ({ ok: true }));
  });
  void app.register(
    async (scope) => {
      // The same path as an open route, but under a prefix: not open, so refused.
      scope.get("/health", async () => ({ status: "ok" }));
    },
    { prefix: "/public/v1" },
  );
  await assert.rejects(async () => {
    await app.ready();
  }, /GET \/public\/v1\/health has no sign-in check/);
  await app.close();
});

test("a preHandler that is not a marked sign-in check does not count", async () => {
  const app = Fastify({ logger: false });
  guardRouteSignIn(app);
  assert.throws(
    () => app.post("/v1/only-idempotency", { preHandler: [idempotencyOnly] }, async () => ({})),
    /POST \/v1\/only-idempotency has no sign-in check/,
  );
  // With a marked sign-in check first, other steps may follow it.
  app.post("/v1/signed-in", { preHandler: [signIn, idempotencyOnly] }, async () => ({}));
  await app.close();
});
