/**
 * Model and tool breakers shared through PostgreSQL (E11, doc 19 section 4,
 * item 9): when one API copy opens a breaker, every copy on the database
 * stops calling that dependency too, for the same time, on the database's
 * clock. Each copy reads the shared state at most once a second, and a
 * database it cannot reach never fails a turn. The tests that need a
 * database run only with EUNOMIA_DATABASE_URL set, each in a schema of its
 * own so they never touch another test's breakers.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import pg from "pg";
import { buildApp } from "../server.js";
import { unguardedSpend } from "../spend/spend-guard.js";
import { QUOTA_BREAKER_SHARED_MS, SharedBreakers, type BreakerConfig } from "./circuit-breaker.js";
import { withTempDir } from "./test-temp-dir.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const needsDatabase = {
  skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)",
};
/** The production defaults (breakersFromEnv): 3 failures in a row open a breaker for 30 s. */
const DEFAULTS: BreakerConfig = { failureThreshold: 3, resetMs: 30_000 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A schema of its own and a URL whose connections use it, so these breakers are never shared with another test. */
async function ownSchema(): Promise<{
  url: string;
  table: string;
  drop: () => Promise<void>;
  admin: pg.Pool;
}> {
  const schema = `breaker_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query(`create schema ${schema}`);
  const url = new URL(databaseUrl ?? "");
  url.searchParams.set("options", `-c search_path=${schema}`);
  return {
    url: url.toString(),
    table: `${schema}.dependency_breakers`,
    admin,
    drop: async () => {
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    },
  };
}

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
    spendGuard: unguardedSpend,
  };
}

const onlineTurn = (app: Pick<ReturnType<typeof buildApp>, "inject">) =>
  app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: "Bearer demo-customer-001" },
    payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
  });

const fallbackOf = (body: string) =>
  (JSON.parse(body) as { modelMode?: { fallbackReason?: string } }).modelMode?.fallbackReason;

test(
  "two API copies on one database: a model failing on one copy opens the breaker, and the other copy stops calling it",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pools = [0, 1].map(() => new pg.Pool({ connectionString: db.url }));
    const calls = [0, 0];
    await withTempDir("eunomia-breakers-pg-", async (dir) => {
      const apps = await Promise.all(
        pools.map(async (pool, index) =>
          buildApp({
            ...(await copyPaths(dir, `copy-${index}`)),
            breakers: new SharedBreakers(pool, DEFAULTS),
            onlineComposer: async () => {
              calls[index]! += 1;
              throw new Error("provider down");
            },
          }),
        ),
      );
      try {
        // Copy B reads the shared state once while every breaker is still closed.
        const before = await onlineTurn(apps[1]!);
        assert.equal(fallbackOf(before.body), "online_model_failed");
        assert.equal(calls[1], 1, "copy B called the model while its breaker was closed");
        // Three failures in a row on copy A open its breaker for 30 s.
        for (let turn = 0; turn < 3; turn += 1) {
          const reply = await onlineTurn(apps[0]!);
          assert.equal(reply.statusCode, 200, reply.body);
          assert.equal(fallbackOf(reply.body), "online_model_failed");
        }
        assert.equal(calls[0], 3);
        assert.equal(fallbackOf((await onlineTurn(apps[0]!)).body), "breaker_open");
        // Copy B obeys it once its one-second view of the shared state is renewed.
        await sleep(1_100);
        const after = await onlineTurn(apps[1]!);
        assert.equal(after.statusCode, 200, after.body);
        assert.equal(fallbackOf(after.body), "breaker_open", "copy B refuses the dead model too");
        assert.equal(calls[1], 1, "copy B did not call the model again");
        const rows = await db.admin.query<{ breaker_name: string; reason: string | null }>(
          `select breaker_name, reason from ${db.table}`,
        );
        assert.deepEqual(rows.rows, [{ breaker_name: "compose:gpt-4o-mini", reason: null }]);
      } finally {
        await Promise.all(apps.map((app) => app.close()));
      }
    });
    await Promise.all(pools.map((pool) => pool.end()));
    await db.drop();
  },
);

test(
  "shared store: tool and model breakers, a 429 and an exhausted quota open on every copy; reset closes them all",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pools = [0, 1].map(() => new pg.Pool({ connectionString: db.url }));
    try {
      const [a, b] = pools.map((pool) => new SharedBreakers(pool, DEFAULTS, { refreshMs: 0 }));
      // Two failures do not open it; neither copy refuses.
      await a!.get("tool:balance").recordFailure();
      await a!.get("tool:balance").recordFailure();
      assert.equal(await b!.get("tool:balance").isOpen(), false);
      // The counts are each copy's own: a third failure elsewhere does not add up.
      await b!.get("tool:balance").recordFailure();
      assert.equal(await a!.get("tool:balance").isOpen(), false);
      // The third in a row on copy A opens it on both; other breakers stay closed.
      await a!.get("tool:balance").recordFailure();
      assert.equal(await a!.get("tool:balance").isOpen(), true);
      assert.equal(await b!.get("tool:balance").isOpen(), true);
      assert.equal(await b!.get("tool:binDay").isOpen(), false, "one tool down leaves the others");
      // A 429 and an exhausted quota open it on every copy, with the reason.
      await a!.get("compose:gpt-4o").openFor(60_000);
      await b!.get("compose:gpt-4o-mini").openUntilReset("insufficient_quota");
      assert.equal(await b!.get("compose:gpt-4o").isOpen(), true);
      assert.deepEqual(await a!.get("compose:gpt-4o-mini").state(), {
        open: true,
        consecutiveFailures: 0,
        reason: "insufficient_quota",
      });
      // Shared for a bounded time (1 hour), never "for ever": a row with no end would outlive every restart.
      const closesIn = await pools[0]!.query<{ ms: number }>(
        `select (extract(epoch from open_until - clock_timestamp()) * 1000)::double precision as ms
         from dependency_breakers where breaker_name = 'compose:gpt-4o-mini'`,
      );
      const ms = Number(closesIn.rows[0]!.ms);
      assert.ok(ms > QUOTA_BREAKER_SHARED_MS - 60_000 && ms <= QUOTA_BREAKER_SHARED_MS, String(ms));
      // An operator's reset on one copy closes it for every copy.
      await a!.get("compose:gpt-4o-mini").reset();
      assert.equal(await a!.get("compose:gpt-4o-mini").isOpen(), false);
      assert.equal(await b!.get("compose:gpt-4o-mini").isOpen(), false);
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      await db.drop();
    }
  },
);

test(
  "shared store: the open time is the database's, so a copy whose clock is far off still closes it on time",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pools = [0, 1].map(() => new pg.Pool({ connectionString: db.url }));
    try {
      const config = { failureThreshold: 1, resetMs: 400 };
      const a = new SharedBreakers(pools[0]!, config, { refreshMs: 0 });
      // Copy B's clock reads 25 years ago; only its own elapsed time is used.
      let offset = 0;
      const slowClock = { now: () => Date.now() - 25 * 365 * 86_400_000 + offset };
      const b = new SharedBreakers(pools[1]!, { ...config, clock: slowClock }, { refreshMs: 0 });
      await a.get("tool:balance").recordFailure();
      assert.equal(await b.get("tool:balance").isOpen(), true);
      await sleep(500);
      assert.equal(await b.get("tool:balance").isOpen(), false, "closed when the database says so");
      // And a copy whose clock races ahead does not close one early.
      await a.get("tool:balance").openFor(60_000);
      assert.equal(await b.get("tool:balance").isOpen(), true);
      offset = 59_000;
      assert.equal(
        await b.get("tool:balance").isOpen(),
        true,
        "its view is read again, not guessed",
      );
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      await db.drop();
    }
  },
);

test(
  "shared store: an exhausted quota stays open on every copy for the quota cap, not the 30 s window, then closes on all",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pools = [0, 1].map(() => new pg.Pool({ connectionString: db.url }));
    try {
      // Shortened for the test: a 100 ms window and a 600 ms quota cap.
      const config = { failureThreshold: 3, resetMs: 100 };
      const options = { refreshMs: 0, quotaSharedMs: 600 };
      const [a, b] = pools.map((pool) => new SharedBreakers(pool, config, options));
      await a!.get("compose:gpt-4o").openUntilReset("insufficient_quota");
      await sleep(300);
      assert.equal(await b!.get("compose:gpt-4o").isOpen(), true, "still open past the window");
      assert.equal(await a!.get("compose:gpt-4o").isOpen(), true);
      await sleep(400);
      assert.equal(await b!.get("compose:gpt-4o").isOpen(), false, "closed after the cap");
      assert.equal(
        await a!.get("compose:gpt-4o").isOpen(),
        false,
        "the copy that opened it closes it too, so all try again together",
      );
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      await db.drop();
    }
  },
);

test(
  "shared store: the later closing time wins, so one copy never shortens another's wait",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pool = new pg.Pool({ connectionString: db.url });
    try {
      const a = new SharedBreakers(pool, { failureThreshold: 1, resetMs: 200 }, { refreshMs: 0 });
      const b = new SharedBreakers(pool, { failureThreshold: 1, resetMs: 200 }, { refreshMs: 0 });
      await a.get("compose:gpt-4o").openFor(60_000);
      // Copy B's own failure opens it for 200 ms; the shared 60 s stays.
      await b.get("compose:gpt-4o").recordFailure();
      await sleep(300);
      assert.equal(await b.get("compose:gpt-4o").isOpen(), true);
      const fresh = new SharedBreakers(pool, DEFAULTS, { refreshMs: 0 });
      assert.deepEqual(await fresh.get("compose:gpt-4o").state(), {
        open: true,
        consecutiveFailures: 0,
        reason: "rate_limited",
      });
    } finally {
      await pool.end();
      await db.drop();
    }
  },
);

test(
  "shared store: the table is read at most once a second, however many calls; a success writes nothing",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const pool = new pg.Pool({ connectionString: db.url });
    const statements: string[] = [];
    const counted = {
      query: (text: string, values?: unknown[]) => {
        statements.push(text);
        return pool.query(text, values);
      },
    } as unknown as pg.Pool;
    try {
      const breakers = new SharedBreakers(counted, DEFAULTS);
      await Promise.all(
        Array.from({ length: 200 }, async (_, index) => {
          const breaker = breakers.get(index % 2 ? "tool:balance" : "compose:gpt-4o");
          if (!(await breaker.isOpen())) breaker.recordSuccess();
        }),
      );
      // And one after another, as turns arrive through the second.
      for (let call = 0; call < 50; call += 1) {
        assert.equal(await breakers.get("tool:balance").isOpen(), false);
      }
      const reads = statements.filter((text) => text.includes("from dependency_breakers"));
      assert.equal(reads.length, 1, "one read for 250 calls in the same second");
      assert.equal(
        statements.filter((text) => /insert|delete/.test(text) && !text.includes("create table"))
          .length,
        0,
        "successes write nothing",
      );
    } finally {
      await pool.end();
      await db.drop();
    }
  },
);

test("database unreachable: this copy's own breakers still work and nothing throws", async () => {
  // Nothing listens on port 1.
  const pool = new pg.Pool({
    connectionString: "postgres://eunomia:x@127.0.0.1:1/eunomia",
    connectionTimeoutMillis: 500,
  });
  const errors: string[] = [];
  try {
    const breakers = new SharedBreakers(pool, DEFAULTS, {
      onError: (_error, action) => errors.push(action),
      refreshMs: 0,
    });
    const breaker = breakers.get("compose:gpt-4o");
    assert.equal(await breaker.isOpen(), false, "an unreadable store does not stop calls");
    await breaker.recordFailure();
    await breaker.recordFailure();
    assert.equal(await breaker.isOpen(), false);
    await breaker.recordFailure();
    assert.equal(await breaker.isOpen(), true, "three failures here still open it here");
    assert.ok(errors.includes("read") && errors.includes("open"), errors.join(","));
  } finally {
    await pool.end();
  }
});

test("database unreachable: a turn is still answered, the breaker logged and not in the way", async () => {
  const pool = new pg.Pool({
    connectionString: "postgres://eunomia:x@127.0.0.1:1/eunomia",
    connectionTimeoutMillis: 500,
  });
  let composed = 0;
  await withTempDir("eunomia-breakers-down-", async (dir) => {
    const app = buildApp({
      ...(await copyPaths(dir, "copy")),
      breakers: new SharedBreakers(pool, DEFAULTS),
      onlineComposer: async () => {
        composed += 1;
        return "You hold £157,500.00 in total.";
      },
    });
    try {
      const reply = await onlineTurn(app);
      assert.equal(reply.statusCode, 200, reply.body);
      assert.equal(composed, 1);
      assert.equal(fallbackOf(reply.body) ?? null, null, "the model answered");
    } finally {
      await app.close();
    }
  });
  await pool.end();
});

/** Captures the server's log lines, to read which breaker store it chose and what it warned of. */
function logCapture() {
  const lines: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split("\n")) {
        if (line.trim()) lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      done();
    },
  });
  const store = () => lines.find((line) => "breakerStore" in line)?.breakerStore;
  return { stream, store, lines };
}

test(
  "a server started with a database keeps its breakers in PostgreSQL; one given a trace file keeps them in memory",
  needsDatabase,
  async () => {
    const db = await ownSchema();
    const saved = process.env.EUNOMIA_DATABASE_URL;
    process.env.EUNOMIA_DATABASE_URL = db.url;
    // A quota breaker left open by an earlier start, so this start must warn of it.
    const earlier = new pg.Pool({ connectionString: db.url });
    await new SharedBreakers(earlier, DEFAULTS)
      .get("compose:gpt-4o")
      .openUntilReset("insufficient_quota");
    await earlier.end();
    try {
      const shared = logCapture();
      const app = buildApp({
        logger: { level: "info", stream: shared.stream },
        spendGuard: unguardedSpend,
        onlineComposer: async () => {
          throw new Error("provider down");
        },
      });
      try {
        assert.equal(shared.store(), "postgres");
        let warning: Record<string, unknown> | undefined;
        for (let tries = 0; tries < 100 && !warning; tries += 1) {
          warning = shared.lines.find((line) => "quotaBreakers" in line);
          if (!warning) await sleep(20);
        }
        assert.equal(warning?.level, 40, "a warning");
        const listed = warning?.quotaBreakers as Array<{ name: string; closesAt: string }>;
        assert.deepEqual(
          listed.map((breaker) => breaker.name),
          ["compose:gpt-4o"],
        );
        const closesIn = Date.parse(listed[0]!.closesAt) - Date.now();
        assert.ok(closesIn > 0 && closesIn <= QUOTA_BREAKER_SHARED_MS, "with when it closes");
        for (let turn = 0; turn < 3; turn += 1) {
          const reply = await onlineTurn(app);
          assert.equal(reply.statusCode, 200, reply.body);
        }
        const rows = await db.admin.query(`select breaker_name from ${db.table} order by 1`);
        assert.deepEqual(rows.rows, [
          { breaker_name: "compose:gpt-4o" },
          { breaker_name: "compose:gpt-4o-mini" },
        ]);
      } finally {
        await app.close();
      }

      await withTempDir("eunomia-breakers-memory-", async (dir) => {
        const memory = logCapture();
        const single = buildApp({
          ...(await copyPaths(dir, "copy")),
          logger: { level: "info", stream: memory.stream },
        });
        try {
          assert.equal(memory.store(), "memory");
        } finally {
          await single.close();
        }
      });
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
      await db.drop();
    }
  },
);
