/**
 * Rate limits kept in PostgreSQL (E11, doc 19 section 4, item 9): two API
 * copies on one database share one count per customer, parallel requests
 * from both never get past the limit, the window is timed by the database's
 * clock, and counts stay per customer and per scope. The tests that need a
 * database run only with EUNOMIA_DATABASE_URL set.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import pg from "pg";
import { platformAuthenticator } from "../platform/authenticate.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { buildApp } from "../server.js";
import {
  LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS,
  PostgresRateLimiter,
  type RateLimiter,
} from "./rate-limit.js";
import { withTempDir } from "./test-temp-dir.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const needsDatabase = {
  skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)",
};
/** Every subject id these tests write starts with this, so cleanup finds them all. */
const PREFIX = "rate-test-";
const subject = () => `${PREFIX}${randomUUID()}`;
const minute = (maxPerWindow: number) => ({ maxPerWindow, windowMs: 60_000 });
const pools = (n: number) =>
  Array.from({ length: n }, () => new pg.Pool({ connectionString: databaseUrl, max: 10 }));
const cleanUp = async (pool: pg.Pool) => {
  await pool.query("delete from rate_limit_hits where subject_id like $1", [`${PREFIX}%`]);
  await pool.query("delete from rate_limit_windows where subject_id like $1", [`${PREFIX}%`]);
};

/** File stores of one API copy, each in its own folder, as two machines would have. */
async function copyPaths(dir: string, name: string) {
  const own = join(dir, name);
  await mkdir(own, { recursive: true });
  return {
    approvalStorePath: join(own, "approvals.json"),
    challengeStorePath: join(own, "challenges.json"),
    traceStorePath: join(own, "traces.json"),
    policyAuditPath: join(own, "policy-audit.jsonl"),
    conversationStorePath: join(own, "conversations.json"),
  };
}

const chat = (app: { inject: ReturnType<typeof buildApp>["inject"] }, token: string) =>
  app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: `Bearer ${token}` },
    payload: { message: "what is my balance?" },
  });

test(
  "two API copies on one database share one limit per customer: 429 on either copy once it is used up",
  needsDatabase,
  async () => {
    // A schema of its own: the demo customer's count is never shared with another test file.
    const schema = `rate_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [poolA, poolB] = [0, 1].map(() => new pg.Pool({ connectionString: url.toString() }));
    // The demo sign-in token "demo-customer-001" is customer "customer-001".
    const customer = "demo-customer-001";
    await withTempDir("eunomia-rate-limit-pg-", async (dir) => {
      // Each copy has its own pool and limiter; only the database is shared.
      const apps = await Promise.all(
        [poolA!, poolB!].map(async (pool, index) =>
          buildApp({
            ...(await copyPaths(dir, `copy-${index}`)),
            rateLimiter: new PostgresRateLimiter(pool, minute(3), "customer"),
          }),
        ),
      );
      try {
        // Three turns, spread over both copies, use up the limit of three.
        for (const app of [apps[0]!, apps[1]!, apps[0]!]) {
          assert.equal((await chat(app, customer)).statusCode, 200);
        }
        // The fourth is refused whichever copy it reaches: one count, not two.
        for (const app of apps) {
          const limited = await chat(app, customer);
          assert.equal(limited.statusCode, 429);
          const retryAfter = Number(limited.headers["retry-after"]);
          assert.ok(retryAfter >= 59 && retryAfter <= 60, `Retry-After ${retryAfter}`);
          const body = limited.json() as {
            errorClass: string;
            reply: string;
            retryable: boolean;
            traceId: string;
          };
          assert.equal(body.errorClass, "rate_limited");
          assert.equal(body.reply, "You're sending messages quickly. Please wait a moment.");
          assert.equal(body.retryable, true);
          assert.equal(limited.headers["x-trace-id"], body.traceId);
        }
        // Another customer has a count of their own.
        assert.equal((await chat(apps[1]!, "demo-customer-002")).statusCode, 200);
        const counts = await admin.query<{ subject_id: string; n: number }>(
          `select subject_id, hits_in_window as n from ${schema}.rate_limit_windows order by subject_id`,
        );
        assert.deepEqual(counts.rows, [
          { subject_id: "customer-001", n: 3 },
          { subject_id: "customer-002", n: 1 },
        ]);
      } finally {
        await Promise.all(apps.map((app) => app.close()));
      }
    });
    await Promise.all([poolA!.end(), poolB!.end()]);
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  },
);

test(
  "2 x N requests at once from two copies allow exactly N; counts are per subject and per scope",
  needsDatabase,
  async () => {
    const [poolA, poolB] = pools(2);
    const limit = 10;
    const [a, b] = [poolA!, poolB!].map(
      (pool) => new PostgresRateLimiter(pool, minute(limit), "customer"),
    );
    try {
      for (let round = 0; round < 3; round += 1) {
        const me = subject();
        const decisions = await Promise.all(
          Array.from({ length: 2 * limit }, (_, i) => (i % 2 === 0 ? a! : b!).take(me)),
        );
        assert.equal(decisions.filter((d) => d.allowed).length, limit, `round ${round}`);
        for (const refused of decisions.filter((d) => !d.allowed)) {
          assert.ok(!refused.allowed && refused.retryAfterSeconds >= 59);
        }
        // The same id under the platform-key scope, and another customer, start from nothing.
        const key = new PostgresRateLimiter(poolB!, minute(limit), "platform_key");
        assert.equal((await key.take(me)).allowed, true);
        assert.equal((await a!.take(subject())).allowed, true);
        assert.equal((await b!.take(me)).allowed, false);
      }
    } finally {
      await cleanUp(poolA!);
      await Promise.all([poolA!.end(), poolB!.end()]);
    }
  },
);

test(
  "under parallel load from two copies, no window of the stored turn times holds more than the limit",
  needsDatabase,
  async () => {
    // A schema of its own, with a log of every turn the limiter counted (its own rows are pruned).
    const schema = `rate_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const [poolA, poolB] = [0, 1].map(
      () => new pg.Pool({ connectionString: url.toString(), max: 10 }),
    );
    try {
      for (const [limit, windowMs] of [
        [10, 300],
        [5, 200],
      ] as const) {
        const config = { maxPerWindow: limit, windowMs };
        const copies = [poolA!, poolB!].map(
          (pool) => new PostgresRateLimiter(pool, config, "customer"),
        );
        await copies[0]!.ready();
        await admin.query(
          `create table if not exists ${schema}.counted (subject_id text, hit_at timestamptz);
           create or replace function ${schema}.log_counted() returns trigger language plpgsql as
             $log$ begin insert into ${schema}.counted values (new.subject_id, new.hit_at); return new; end $log$;
           drop trigger if exists log_counted on ${schema}.rate_limit_hits;
           create trigger log_counted after insert on ${schema}.rate_limit_hits
             for each row execute function ${schema}.log_counted();`,
        );
        const me = subject();
        // Twenty workers, ten on each copy, sending again at once for 1.5 s.
        const until = Date.now() + 1_500;
        let allowed = 0;
        await Promise.all(
          Array.from({ length: 20 }, async (_, i) => {
            while (Date.now() < until) {
              if ((await copies[i % 2]!.take(me)).allowed) allowed += 1;
            }
          }),
        );
        const stored = await admin.query<{ at_us: string }>(
          `select (extract(epoch from hit_at) * 1000000)::bigint::text as at_us
           from ${schema}.counted where subject_id = $1 order by hit_at`,
          [me],
        );
        const times = stored.rows.map((row) => BigInt(row.at_us));
        assert.equal(times.length, allowed, "every allowed turn was stored once");
        assert.ok(allowed > limit, `the load crossed several windows (${allowed} allowed)`);
        // For each stored time t, the turns counted in the window ending at t: (t - window, t].
        const windowUs = BigInt(windowMs * 1000);
        let worst = 0;
        let first = 0;
        for (let last = 0; last < times.length; last += 1) {
          while (times[first]! <= times[last]! - windowUs) first += 1;
          worst = Math.max(worst, last - first + 1);
        }
        assert.ok(
          worst <= limit,
          `limit ${limit} per ${windowMs} ms: one window held ${worst} turns`,
        );
      }
    } finally {
      await Promise.all([poolA!.end(), poolB!.end()]);
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    }
  },
);

test(
  "the window is 60 seconds by the database's clock: refused until the oldest turn is 60 s old",
  needsDatabase,
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const limiter = new PostgresRateLimiter(pool, minute(2), "customer");
    const me = subject();
    // Moves every kept turn of this customer back in time, as if they were sent earlier.
    const age = (ms: number) =>
      pool.query(
        "update rate_limit_hits set hit_at = hit_at - make_interval(secs => $2::double precision / 1000) where subject_id = $1",
        [me, ms],
      );
    try {
      assert.equal((await limiter.take(me)).allowed, true);
      assert.equal((await limiter.take(me)).allowed, true);
      const full = await limiter.take(me);
      assert.ok(!full.allowed && full.retryAfterSeconds === 60, JSON.stringify(full));
      // The kept times are the database's: within a second of its now().
      const drift = await pool.query<{ ms: number }>(
        "select max(abs(extract(epoch from (now() - hit_at)) * 1000))::float8 as ms from rate_limit_hits where subject_id = $1",
        [me],
      );
      assert.ok(drift.rows[0]!.ms < 1_000, `${drift.rows[0]!.ms} ms`);
      await age(59_500);
      const almost = await limiter.take(me);
      assert.ok(!almost.allowed && almost.retryAfterSeconds === 1, JSON.stringify(almost));
      // Past 60 s the two turns leave the window: two more are allowed, then refused again.
      await age(600);
      assert.equal((await limiter.take(me)).allowed, true);
      assert.equal((await limiter.take(me)).allowed, true);
      assert.equal((await limiter.take(me)).allowed, false);
      const kept = await pool.query<{ n: number }>(
        "select count(*)::int as n from rate_limit_hits where subject_id = $1",
        [me],
      );
      assert.equal(kept.rows[0]!.n, 2, "turns that left the window are deleted");
    } finally {
      await cleanUp(pool);
      await pool.end();
    }
  },
);

test("idle subjects are removed with their turns; live ones kept", needsDatabase, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const limiter = new PostgresRateLimiter(pool, minute(5), "customer");
  const [idle, live] = [subject(), subject()];
  try {
    await limiter.take(idle);
    await limiter.take(live);
    await pool.query(
      "update rate_limit_windows set expires_at = now() - interval '1 second' where subject_id = $1",
      [idle],
    );
    await pool.query(
      "update rate_limit_hits set hit_at = now() - interval '61 seconds' where subject_id = $1",
      [idle],
    );
    assert.ok((await limiter.removeIdle()) >= 1);
    const left = await pool.query<{ subject_id: string; hits: number }>(
      `select w.subject_id, (select count(*)::int from rate_limit_hits h
         where h.limit_scope = w.limit_scope and h.subject_id = w.subject_id) as hits
       from rate_limit_windows w where w.subject_id = any($1)`,
      [[idle, live]],
    );
    assert.deepEqual(left.rows, [{ subject_id: live, hits: 1 }]);
    const orphans = await pool.query<{ n: number }>(
      "select count(*)::int as n from rate_limit_hits where subject_id = $1",
      [idle],
    );
    assert.equal(orphans.rows[0]!.n, 0);
  } finally {
    await cleanUp(pool);
    await pool.end();
  }
});

test(
  "a server started with a database keeps its rate limits in PostgreSQL; one given a trace file keeps them in memory",
  needsDatabase,
  async () => {
    // A schema of its own, so the server's tables never touch the shared ones.
    const schema = `rate_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const saved = process.env.EUNOMIA_DATABASE_URL;
    process.env.EUNOMIA_DATABASE_URL = url.toString();
    try {
      const app = buildApp({ logger: false, rateLimit: minute(1) });
      try {
        assert.equal((await chat(app, "demo-customer-001")).statusCode, 200);
        assert.equal((await chat(app, "demo-customer-001")).statusCode, 429);
      } finally {
        await app.close();
      }
      const rows = await admin.query<{ limit_scope: string; subject_id: string; n: number }>(
        `select limit_scope, subject_id, hits_in_window as n from ${schema}.rate_limit_windows`,
      );
      assert.deepEqual(rows.rows, [{ limit_scope: "customer", subject_id: "customer-001", n: 1 }]);
      // A second server on the same database: the count is already used up there too.
      const again = buildApp({ logger: false, rateLimit: minute(1) });
      try {
        assert.equal((await chat(again, "demo-customer-001")).statusCode, 429);
      } finally {
        await again.close();
      }
      await withTempDir("eunomia-rate-limit-files-", async (dir) => {
        const single = buildApp({ ...(await copyPaths(dir, "copy")), rateLimit: minute(1) });
        try {
          assert.equal((await chat(single, "demo-customer-002")).statusCode, 200);
        } finally {
          await single.close();
        }
      });
      const memoryOnly = await admin.query(
        `select 1 from ${schema}.rate_limit_windows where subject_id = 'customer-002'`,
      );
      assert.equal(memoryOnly.rowCount, 0, "the single copy with a trace file counted in memory");
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    }
  },
);

test(
  "a server started with a database keeps each platform key's limit in PostgreSQL, apart from customers'",
  needsDatabase,
  async () => {
    const schema = `rate_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const keysPool = new pg.Pool({ connectionString: url.toString() });
    const saved = process.env.EUNOMIA_DATABASE_URL;
    process.env.EUNOMIA_DATABASE_URL = url.toString();
    try {
      const { key, secret } = newPlatformKey({
        partnerId: "test-partner",
        name: "rate",
        scope: "runtime",
        now: new Date().toISOString(),
      });
      await new PostgresPlatformKeyStore(keysPool).insert(key);
      const app = buildApp({ logger: false });
      try {
        // Signed in and counted, then refused for its empty body: the key check ran.
        const response = await app.inject({
          method: "POST",
          url: "/public/v1/conversations",
          headers: { authorization: `Bearer ${secret}` },
          payload: {},
        });
        assert.equal(response.statusCode, 400, response.body);
      } finally {
        await app.close();
      }
      const rows = await admin.query<{ limit_scope: string; subject_id: string; n: number }>(
        `select limit_scope, subject_id, hits_in_window as n from ${schema}.rate_limit_windows`,
      );
      assert.deepEqual(rows.rows, [{ limit_scope: "platform_key", subject_id: key.keyId, n: 1 }]);
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
      await keysPool.end();
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    }
  },
);

test("database unreachable: a turn is refused with 503 and Retry-After: 5, never run", async () => {
  // Port 1 refuses connections: the limit store cannot answer.
  const pool = new pg.Pool({
    connectionString: "postgres://nobody:x@127.0.0.1:1/none",
    connectionTimeoutMillis: 500,
  });
  pool.on("error", () => {});
  let composed = 0;
  await withTempDir("eunomia-rate-limit-down-", async (dir) => {
    const app = buildApp({
      ...(await copyPaths(dir, "copy")),
      rateLimiter: new PostgresRateLimiter(pool, minute(30), "customer"),
      onlineComposer: async () => {
        composed += 1;
        return "never";
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(
        response.headers["retry-after"],
        String(LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS),
      );
      assert.equal(response.headers["retry-after"], "5");
      const body = response.json() as { error: string; traceId: string; retryable: boolean };
      assert.equal(body.error, "rate limit store unavailable");
      assert.match(body.traceId, /^[0-9a-f-]{36}$/);
      assert.equal(response.headers["x-trace-id"], body.traceId);
      assert.equal(body.retryable, true);
      assert.equal(composed, 0, "the turn was not run");
    } finally {
      await app.close();
    }
  });
  await pool.end();
});

test("any other limit store error: a turn is refused with 500, no Retry-After, never run", async () => {
  const broken: RateLimiter = {
    take: async () => {
      throw new Error("function rate_limit_take(text) does not exist");
    },
  };
  let composed = 0;
  await withTempDir("eunomia-rate-limit-broken-", async (dir) => {
    const app = buildApp({
      ...(await copyPaths(dir, "copy")),
      rateLimiter: broken,
      onlineComposer: async () => {
        composed += 1;
        return "never";
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
      });
      assert.equal(response.statusCode, 500);
      assert.equal(response.headers["retry-after"], undefined);
      const body = response.json() as { error: string; traceId: string };
      assert.equal(body.error, "rate limit store failed");
      assert.equal(response.headers["x-trace-id"], body.traceId);
      assert.equal(composed, 0, "the turn was not run");
    } finally {
      await app.close();
    }
  });
});

test("platform key limit store: unreachable gives 503 with Retry-After: 5, any other error 500", async () => {
  const store = new MemoryPlatformKeyStore();
  const { key, secret } = newPlatformKey({
    partnerId: "test-partner",
    name: "a",
    scope: "runtime",
    now: new Date().toISOString(),
  });
  await store.insert(key);
  for (const [error, status] of [
    [Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }), 503],
    [new Error("relation rate_limit_windows does not exist"), 500],
  ] as const) {
    const app = Fastify({ logger: false });
    const authenticate = platformAuthenticator(store, {
      limiter: {
        take: async () => {
          throw error;
        },
      },
    });
    app.get("/runtime", { preHandler: authenticate("runtime") }, async () => ({ ok: true }));
    await app.ready();
    const response = await app.inject({
      method: "GET",
      url: "/runtime",
      headers: { authorization: `Bearer ${secret}` },
    });
    assert.equal(response.statusCode, status);
    assert.equal(response.headers["retry-after"], status === 503 ? "5" : undefined);
    assert.equal(response.json().code, status === 503 ? "unavailable" : "internal");
    await app.close();
  }
});
