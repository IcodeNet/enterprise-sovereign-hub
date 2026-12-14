/**
 * Pins today's platform-key rules (E04, policy engine, issue #5), from
 * authenticate.ts: what a partner system's key gets on a route that needs a
 * "runtime" key and on one that needs a "config" key. This test documents the
 * rules; it does not change them. The inventory is
 * docs/industrialisation/14-e04-policy-inventory.md (R8).
 *
 * Status codes: 200 let through; 401 not signed in (no key, or one that is
 * unknown, revoked or expired); 403 signed in but not allowed (the wrong
 * scope); 429 too many requests (the key is over its rate limit); 503 the
 * key store cannot answer right now.
 *
 * A key also belongs to one partner, and a request it lets through carries
 * that partner, which the public API uses to reach only the partner's own
 * conversations, customers and write cards (routes/public-api.ts; pinned in
 * shared/tenant-isolation-partner-keys.test.ts).
 */
import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { CustomerRateLimiter } from "../shared/rate-limit.js";
import { platformAuthenticator } from "./authenticate.js";
import {
  MemoryPlatformKeyStore,
  newPlatformKey,
  type KeyScope,
  type PlatformKeyStore,
} from "./keys.js";

const NOW = "2026-12-13T12:00:00.000Z";
/** Every key belongs to one partner (PR #48, #62); these tests use one. */
const PARTNER = "partner-test";

async function routes(store: PlatformKeyStore, limiter?: CustomerRateLimiter) {
  const app = Fastify({ logger: false });
  const authenticate = platformAuthenticator(store, {
    now: () => Date.parse(NOW),
    ...(limiter ? { limiter } : {}),
  });
  app.get("/runtime", { preHandler: authenticate("runtime") }, async () => ({ ok: true }));
  app.get("/config", { preHandler: authenticate("config") }, async () => ({ ok: true }));
  await app.ready();
  return async (url: string, secret?: string) =>
    (
      await app.inject({
        method: "GET",
        url,
        headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` },
      })
    ).statusCode;
}

async function keyOf(
  store: MemoryPlatformKeyStore,
  scope: KeyScope,
  changes: { expiresAt?: string; revokedAt?: string } = {},
) {
  const { key, secret } = newPlatformKey({ name: scope, scope, now: NOW, partnerId: PARTNER });
  await store.insert({ ...key, ...changes });
  return secret;
}

test("platform-key rules today: each kind of key on each scope of route", async () => {
  const store = new MemoryPlatformKeyStore();
  const call = await routes(store);
  const runtime = await keyOf(store, "runtime");
  const config = await keyOf(store, "config");
  const revoked = await keyOf(store, "runtime", { revokedAt: "2026-12-01T00:00:00.000Z" });
  const expired = await keyOf(store, "runtime", { expiresAt: "2026-12-13T11:59:59.000Z" });

  const rows: Array<[string, string | undefined, string, number]> = [
    ["no key", undefined, "/runtime", 401],
    ["a key nobody issued", "eu_pk_not-a-real-key", "/runtime", 401],
    ["a revoked key", revoked, "/runtime", 401],
    ["an expired key", expired, "/runtime", 401],
    ["a runtime key", runtime, "/runtime", 200],
    ["a runtime key on a config route", runtime, "/config", 403],
    ["a config key", config, "/config", 200],
    ["a config key on a runtime route", config, "/runtime", 403],
  ];
  for (const [what, secret, url, status] of rows) {
    assert.equal(await call(url, secret), status, `${what} on ${url}`);
  }
});

test("platform-key rules today: a key over its limit is refused with 429", async () => {
  const store = new MemoryPlatformKeyStore();
  const limiter = new CustomerRateLimiter({ maxPerWindow: 1, windowMs: 60_000 });
  const call = await routes(store, limiter);
  const runtime = await keyOf(store, "runtime");
  assert.equal(await call("/runtime", runtime), 200);
  assert.equal(await call("/runtime", runtime), 429);
});

test("platform-key rules today: a key store that cannot answer refuses with 503, never lets through", async () => {
  const broken = {
    findByHash: async () => {
      throw new Error("store down");
    },
  } as unknown as PlatformKeyStore;
  const call = await routes(broken);
  assert.equal(await call("/runtime", "eu_pk_anything"), 503);
});

test("platform-key rules today: a request let through carries its key's partner", async () => {
  const store = new MemoryPlatformKeyStore();
  const app = Fastify({ logger: false });
  const authenticate = platformAuthenticator(store, { now: () => Date.parse(NOW) });
  app.get("/runtime", { preHandler: authenticate("runtime") }, async (request) => ({
    partnerId: request.platformKey?.partnerId,
  }));
  await app.ready();
  const secret = await keyOf(store, "runtime");
  const response = await app.inject({
    method: "GET",
    url: "/runtime",
    headers: { authorization: `Bearer ${secret}` },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { partnerId: PARTNER });
});
