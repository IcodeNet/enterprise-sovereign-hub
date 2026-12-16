import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import pg from "pg";
import {
  CustomerRateLimiter,
  LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from "../shared/rate-limit.js";
import { platformAuthenticator } from "./authenticate.js";
import {
  hashSecret,
  keyIsLive,
  MemoryPlatformKeyStore,
  newPlatformKey,
  rotateKey,
  type PlatformKeyStore,
} from "./keys.js";
import { PostgresPlatformKeyStore } from "./postgres-keys.js";

const NOW = "2026-11-08T12:00:00.000Z";

async function appWith(store: PlatformKeyStore, limiter?: CustomerRateLimiter) {
  const logs: string[] = [];
  const app = Fastify({
    logger: {
      level: "trace",
      stream: { write: (line: string) => void logs.push(line) },
    },
  });
  const authenticate = platformAuthenticator(store, limiter ? { limiter } : {});
  app.get("/runtime", { preHandler: authenticate("runtime") }, async () => ({ ok: true }));
  app.get("/config", { preHandler: authenticate("config") }, async () => ({ ok: true }));
  await app.ready();
  const call = (url: string, secret?: string) =>
    app.inject({
      method: "GET",
      url,
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
    });
  return { call, logs };
}

test("only the hash is stored; the secret is long and appears in no log", async () => {
  const store = new MemoryPlatformKeyStore();
  const { key, secret } = newPlatformKey({
    partnerId: "test-partner",
    name: "brookfield",
    scope: "runtime",
    now: NOW,
  });
  await store.insert(key);
  assert.ok(secret.length > 40);
  assert.equal(key.secretHash, hashSecret(secret));
  assert.doesNotMatch(JSON.stringify(key), new RegExp(secret));
  const { call, logs } = await appWith(store);
  assert.equal((await call("/runtime", secret)).statusCode, 200);
  assert.doesNotMatch(logs.join("\n"), new RegExp(secret));
});

test("a missing, unknown, revoked or expired key is 401 in the public error shape", async () => {
  const store = new MemoryPlatformKeyStore();
  const revoked = newPlatformKey({
    partnerId: "test-partner",
    name: "a",
    scope: "runtime",
    now: NOW,
  });
  const expired = newPlatformKey({
    partnerId: "test-partner",
    name: "b",
    scope: "runtime",
    now: NOW,
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  await store.insert(revoked.key);
  await store.insert(expired.key);
  await store.revoke(revoked.key.keyId, NOW);
  const { call } = await appWith(store);
  for (const secret of [undefined, "nonsense", revoked.secret, expired.secret]) {
    const response = await call("/runtime", secret);
    assert.equal(response.statusCode, 401, String(secret));
    assert.equal(response.json().code, "unauthenticated");
  }
});

test("a key works only for its own scope", async () => {
  const store = new MemoryPlatformKeyStore();
  const { key, secret } = newPlatformKey({
    partnerId: "test-partner",
    name: "a",
    scope: "runtime",
    now: NOW,
  });
  await store.insert(key);
  const { call } = await appWith(store);
  const response = await call("/config", secret);
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().code, "permission_denied");
});

test("a key store that cannot answer refuses the request", async () => {
  const store = new MemoryPlatformKeyStore();
  store.findByHash = async () => {
    throw new Error("database down at host db-internal");
  };
  const { call } = await appWith(store);
  const response = await call("/runtime", "anything");
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().code, "unavailable");
  assert.doesNotMatch(response.body, /db-internal/);
  // The same Retry-After as the other "try again shortly" 503s (issue #185).
  assert.equal(
    response.headers["retry-after"],
    String(LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS),
  );
  assert.match(response.json().details.trace_id, /^[0-9a-f-]{36}$/);
});

test("a 401 or 403 carries a fresh random trace id that is in the log, never the secret", async () => {
  const store = new MemoryPlatformKeyStore();
  const { key, secret } = newPlatformKey({
    partnerId: "test-partner",
    name: "a",
    scope: "runtime",
    now: NOW,
  });
  await store.insert(key);
  const { call, logs } = await appWith(store);
  const refusals = [
    await call("/runtime"),
    await call("/runtime", "not-a-real-key"),
    await call("/config", secret),
  ];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = refusals.map((response) => {
    const traceId = response.json().details.trace_id;
    assert.match(traceId, uuid, String(response.statusCode));
    const line = logs.find((entry) => entry.includes(traceId));
    assert.ok(line, `trace id ${traceId} is in the log`);
    assert.match(line, /public API error reply/);
    return traceId;
  });
  assert.deepEqual(
    refusals.map((response) => response.statusCode),
    [401, 401, 403],
  );
  assert.equal(new Set(ids).size, ids.length, "each refusal has its own id");
  assert.doesNotMatch(logs.join("\n"), new RegExp(secret));
  assert.doesNotMatch(logs.join("\n"), /not-a-real-key/);
});

test("a key over its limit gets 429; another key is not affected", async () => {
  const store = new MemoryPlatformKeyStore();
  const busy = newPlatformKey({ partnerId: "test-partner", name: "a", scope: "runtime", now: NOW });
  const quiet = newPlatformKey({
    partnerId: "test-partner",
    name: "b",
    scope: "runtime",
    now: NOW,
  });
  await store.insert(busy.key);
  await store.insert(quiet.key);
  const limiter = new CustomerRateLimiter({ maxPerWindow: 1, windowMs: 60_000 });
  const { call } = await appWith(store, limiter);
  assert.equal((await call("/runtime", busy.secret)).statusCode, 200);
  const over = await call("/runtime", busy.secret);
  assert.equal(over.statusCode, 429);
  assert.equal(over.json().code, "resource_exhausted");
  assert.equal((await call("/runtime", quiet.secret)).statusCode, 200);
});

test("rotation gives a new secret and ends the old key after the overlap", async () => {
  const store = new MemoryPlatformKeyStore();
  const old = newPlatformKey({ partnerId: "test-partner", name: "a", scope: "config", now: NOW });
  await store.insert(old.key);
  const now = new Date(NOW);
  const rotated = await rotateKey(store, old.key.keyId, { now, overlapHours: 24 });
  assert.equal(rotated?.key.scope, "config");
  assert.notEqual(rotated?.secret, old.secret);
  const after = await store.find(old.key.keyId);
  assert.equal(keyIsLive(after!, now.getTime() + 23 * 3_600_000), true);
  assert.equal(keyIsLive(after!, now.getTime() + 25 * 3_600_000), false);
  await store.revoke(old.key.keyId, NOW);
  assert.equal(await rotateKey(store, old.key.keyId, { now, overlapHours: 1 }), null);
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "the Postgres key store keeps the contract",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const store = new PostgresPlatformKeyStore(pool);
    const { key, secret } = newPlatformKey({
      partnerId: "test-partner",
      name: "pg-test",
      scope: "runtime",
      now: NOW,
    });
    try {
      await store.insert(key);
      assert.equal((await store.findByHash(hashSecret(secret)))?.keyId, key.keyId);
      assert.equal(await store.findByHash("no-such-hash"), null);
      await store.touch(key.keyId, NOW);
      assert.equal((await store.find(key.keyId))?.lastUsedAt, NOW);
      assert.equal(await store.revoke(key.keyId, NOW), true);
      assert.equal(keyIsLive((await store.find(key.keyId))!, Date.parse(NOW)), false);
    } finally {
      await pool.query("delete from platform_keys where key_id = $1", [key.keyId]);
      await pool.end();
    }
  },
);
