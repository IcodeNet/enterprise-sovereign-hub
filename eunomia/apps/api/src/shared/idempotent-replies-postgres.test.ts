/**
 * Idempotent replies kept in PostgreSQL (E11, doc 19 section 4, item 9): two
 * API copies on one database replay the same reply, a retry that reaches
 * one copy while the other is still running the turn waits for it, and keys
 * stay per customer. Expiry follows the database's clock, and a retry's wait
 * stays inside its budget. Runs only with EUNOMIA_DATABASE_URL set.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { buildApp } from "../server.js";
import {
  PostgresIdempotentReplies,
  REPLAYED_HEADER,
  type Begin,
  type Claim,
  type IdempotentReplyStore,
} from "./idempotent-replies.js";
import { withTempDir } from "./test-temp-dir.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const needsDatabase = {
  skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)",
};
const ok = { status: 200, headers: { "content-type": "application/json" }, payload: '{"a":1}' };
/** Every customer id these tests write starts with this, so cleanup finds them all. */
const PREFIX = "idem-test-";

const noop = () => {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const minutes = (n: number) => n * 60_000;
const customer = () => `${PREFIX}${randomUUID()}`;
const pools = (n: number) =>
  Array.from({ length: n }, () => new pg.Pool({ connectionString: databaseUrl }));
const cleanUp = (pool: pg.Pool) =>
  pool.query("delete from idempotent_replies where customer_id like $1", [`${PREFIX}%`]);

async function waitUntil(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 500 && !done(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function claimOf(begun: Begin): Claim {
  assert.equal(begun.kind, "run");
  if (begun.kind !== "run") throw new Error("not claimed");
  return begun.claim;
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
  };
}

test(
  "two API copies on one database: a retry on the other copy waits for the running turn, then gets the same reply",
  needsDatabase,
  async () => {
    const [poolA, poolB] = pools(2);
    let composed = 0;
    let release: () => void = noop;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await withTempDir("eunomia-idempotency-pg-", async (dir) => {
      // Each copy has its own pool and store; only the database is shared.
      const apps = await Promise.all(
        [poolA!, poolB!].map(async (pool, index) =>
          buildApp({
            ...(await copyPaths(dir, `copy-${index}`)),
            idempotentReplies: new PostgresIdempotentReplies(pool, { pollMs: 20 }),
            onlineComposer: async () => {
              composed += 1;
              await held;
              return "You hold £157,500.00 in total.";
            },
          }),
        ),
      );
      const key = `turn-${randomUUID()}`;
      const send = (app: (typeof apps)[number], token: string, message = "What is my balance?") =>
        app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
          payload: { message, mode: "online", model: "gpt-4o-mini" },
        });
      try {
        const first = send(apps[0]!, "demo-customer-001");
        // Let the first copy claim the key and reach the model before the retry arrives.
        await waitUntil(() => composed > 0);
        const retry = send(apps[1]!, "demo-customer-001");
        await new Promise((resolve) => setTimeout(resolve, 100));
        release();
        const [ran, waited] = await Promise.all([first, retry]);
        assert.equal(ran.statusCode, 200, ran.body);
        assert.equal(ran.headers[REPLAYED_HEADER], undefined);
        assert.equal(composed, 1, "the turn ran once, on the first copy");
        assert.equal(waited.statusCode, 200);
        assert.equal(waited.headers[REPLAYED_HEADER], "true");
        assert.equal(waited.body, ran.body, "the same reply, word for word");
        assert.equal(waited.headers["x-trace-id"], ran.headers["x-trace-id"]);

        // A later retry on either copy gets the same reply too.
        for (const app of apps) {
          const again = await send(app, "demo-customer-001");
          assert.equal(again.headers[REPLAYED_HEADER], "true");
          assert.equal(again.body, ran.body);
        }
        assert.equal(composed, 1);
        // The same key with a different message is refused on the other copy.
        assert.equal((await send(apps[1]!, "demo-customer-001", "Am I covered?")).statusCode, 422);
        // Keys are per customer: another customer's identical key runs their own turn.
        const other = await send(apps[1]!, "demo-customer-002");
        assert.equal(other.statusCode, 200);
        assert.equal(other.headers[REPLAYED_HEADER], undefined);
        assert.notEqual(other.body, ran.body);
        assert.equal(composed, 2);
      } finally {
        release();
        await Promise.all(apps.map((app) => app.close()));
        await poolA!.query("delete from idempotent_replies where idempotency_key = $1", [key]);
      }
    });
    await Promise.all([poolA!.end(), poolB!.end()]);
  },
);

test(
  "Postgres store: a race has one winner; a 'try again' reply or a client that left frees the key; keys are per customer",
  needsDatabase,
  async () => {
    const [poolA, poolB] = pools(2);
    const [a, b] = [poolA!, poolB!].map((pool) => new PostgresIdempotentReplies(pool));
    try {
      const me = customer();
      // Ten claims of one key at once, from both copies: exactly one runs.
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? a! : b!).begin(me, "k-race", "f")),
      );
      assert.equal(results.filter((r) => r.kind === "run").length, 1);
      const winner = results.find((r) => r.kind === "run");
      await a!.finish(claimOf(winner!), ok);
      assert.deepEqual(await b!.begin(me, "k-race", "f"), { kind: "replay", reply: ok });
      // Another customer's identical key is theirs alone.
      assert.equal((await b!.begin(customer(), "k-race", "f")).kind, "run");

      for (const status of [429, 503]) {
        const claim = claimOf(await a!.begin(me, `k-${status}`, "f"));
        await a!.finish(claim, { ...ok, status });
        assert.equal((await b!.begin(me, `k-${status}`, "f")).kind, "run", `${status} is retried`);
      }
      const left = claimOf(await a!.begin(me, "k-left", "f"));
      await a!.abandon(left);
      const retaken = claimOf(await b!.begin(me, "k-left", "f"));
      // A stale hold cannot finish or free the key someone else now holds.
      await a!.finish(left, ok);
      await a!.abandon(left);
      const meanwhile = await a!.begin(me, "k-left", "f");
      assert.equal(meanwhile.kind, "wait");
      await b!.finish(retaken, ok);
      if (meanwhile.kind === "wait") await meanwhile.settled;
      assert.equal((await a!.begin(me, "k-left", "f")).kind, "replay");
    } finally {
      await cleanUp(poolA!);
      await Promise.all([poolA!.end(), poolB!.end()]);
    }
  },
);

test(
  "Postgres store: a reply is kept for its time, and a claim left by a stopped copy is taken over after its time",
  needsDatabase,
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    // Short times, so the test waits on the database's real clock.
    const replies = new PostgresIdempotentReplies(pool, { ttlMs: 400, claimTakeoverMs: 400 });
    const me = customer();
    try {
      await replies.finish(claimOf(await replies.begin(me, "kept", "f")), ok);
      assert.equal((await replies.begin(me, "kept", "f")).kind, "replay", "kept until its time");
      await sleep(600);
      assert.equal((await replies.begin(me, "kept", "f")).kind, "run", "then free again");

      // A claim with no reply, as a copy that stopped mid-turn leaves it.
      claimOf(await replies.begin(me, "orphan", "f"));
      // A different store object stands for another copy, with no promise of this run.
      const other = new PostgresIdempotentReplies(pool, { pollMs: 5 });
      const waiting = await other.begin(me, "orphan", "f", 20);
      assert.equal(waiting.kind, "wait", "still held before the takeover time");
      if (waiting.kind === "wait") await waiting.settled;
      await sleep(600);
      assert.equal((await other.begin(me, "orphan", "f")).kind, "run", "taken over");
    } finally {
      await cleanUp(pool);
      await pool.end();
    }
  },
);

test(
  "Postgres store: expiry follows the database's clock, so a copy whose clock is wrong neither replays too long nor drops a live key",
  needsDatabase,
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const [a, b] = [new PostgresIdempotentReplies(pool), new PostgresIdempotentReplies(pool)];
    const me = customer();
    /** Sets this process's clock (Date only, timers run as normal) `ms` away from the real time. */
    const skewClock = (ms: number) =>
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() + ms });
    try {
      // A copy whose clock is 11 minutes slow keeps a reply (kept for 10 minutes).
      skewClock(-minutes(11));
      await a.finish(claimOf(await a.begin(me, "slow-copy", "f")), ok);
      t.mock.timers.reset();
      // A copy on the right time still replays it: the database says it has 10 minutes left.
      assert.equal(
        (await b.begin(me, "slow-copy", "f")).kind,
        "replay",
        "a slow clock did not shorten the keep time",
      );

      // A reply kept a moment ago is replayed by a copy whose clock is 11 minutes fast.
      await a.finish(claimOf(await a.begin(me, "fast-copy", "f")), ok);
      skewClock(minutes(11));
      const fast = await b.begin(me, "fast-copy", "f");
      t.mock.timers.reset();
      assert.equal(fast.kind, "replay", "a fast clock did not run the turn a second time");

      // A turn still running on one copy is not taken over by a copy 3 minutes fast (takeover is 2).
      claimOf(await a.begin(me, "running", "f"));
      skewClock(minutes(3));
      const retry = await b.begin(me, "running", "f", 0);
      t.mock.timers.reset();
      assert.equal(retry.kind, "wait", "the running turn keeps its key");
      if (retry.kind === "wait") await retry.settled;
    } finally {
      t.mock.timers.reset();
      await cleanUp(pool);
      await pool.end();
    }
  },
);

test(
  "Postgres store: cleanup follows the database's clock, so a copy whose clock is wrong neither removes a live reply nor keeps a run-out one",
  needsDatabase,
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const replies = new PostgresIdempotentReplies(pool);
    const me = customer();
    /** Sets this process's clock (Date only, timers run as normal) `ms` away from the real time. */
    const skewClock = (ms: number) =>
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() + ms });
    const keysLeft = async () =>
      (
        await pool.query<{ idempotency_key: string }>(
          "select idempotency_key from idempotent_replies where customer_id = $1 order by 1",
          [me],
        )
      ).rows.map((row) => row.idempotency_key);
    const insertOld = (key: string) =>
      pool.query(
        `insert into idempotent_replies (customer_id, idempotency_key, fingerprint, claim_id, expires_at)
         values ($1, $2, 'f', $3, now() - interval '1 hour')`,
        [me, key, randomUUID()],
      );
    try {
      // A reply kept a moment ago, for 10 minutes, and one that ran out an hour ago.
      await replies.finish(claimOf(await replies.begin(me, "live", "f")), ok);
      await insertOld("old-1");
      // A copy whose clock is 11 minutes fast cleans up: only the run-out row goes.
      skewClock(minutes(11));
      await replies.removeExpired();
      t.mock.timers.reset();
      assert.deepEqual(await keysLeft(), ["live"], "a fast clock did not remove a live reply");

      // A copy whose clock is 2 hours slow still removes a row that ran out an hour ago.
      await insertOld("old-2");
      skewClock(-minutes(120));
      await replies.removeExpired();
      t.mock.timers.reset();
      assert.deepEqual(await keysLeft(), ["live"], "a slow clock did not keep a run-out row");
    } finally {
      t.mock.timers.reset();
      await cleanUp(pool);
      await pool.end();
    }
  },
);

test(
  "Postgres store: a retry waits only for what is left of its budget for a run on another copy",
  needsDatabase,
  async () => {
    const [poolA, poolB] = pools(2);
    const [a, b] = [poolA!, poolB!].map(
      (pool) => new PostgresIdempotentReplies(pool, { pollMs: 20 }),
    );
    const me = customer();
    try {
      // Copy A holds the key and never finishes.
      claimOf(await a!.begin(me, "held", "f"));
      const started = Date.now();
      const waiting = await b!.begin(me, "held", "f", 200);
      assert.equal(waiting.kind, "wait");
      if (waiting.kind === "wait") await waiting.settled;
      const waitedMs = Date.now() - started;
      assert.ok(waitedMs < 2_000, `waited ${waitedMs} ms for a 200 ms budget`);
    } finally {
      await cleanUp(poolA!);
      await Promise.all([poolA!.end(), poolB!.end()]);
    }
  },
);

test("Postgres store: run-out rows are removed, live ones kept", needsDatabase, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const replies = new PostgresIdempotentReplies(pool);
  const me = customer();
  try {
    await replies.finish(claimOf(await replies.begin(me, "live", "f")), ok);
    await pool.query(
      `insert into idempotent_replies (customer_id, idempotency_key, fingerprint, claim_id, expires_at)
       values ($1, 'old', 'f', $2, now() - interval '1 hour')`,
      [me, randomUUID()],
    );
    assert.ok((await replies.removeExpired()) >= 1);
    const left = await pool.query<{ idempotency_key: string }>(
      "select idempotency_key from idempotent_replies where customer_id = $1",
      [me],
    );
    assert.deepEqual(
      left.rows.map((row) => row.idempotency_key),
      ["live"],
    );
  } finally {
    await cleanUp(pool);
    await pool.end();
  }
});

test(
  "a server started with a database keeps idempotent replies in PostgreSQL",
  needsDatabase,
  async () => {
    // A schema of its own, so the server's tables never touch the shared ones.
    const schema = `idem_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const saved = process.env.EUNOMIA_DATABASE_URL;
    process.env.EUNOMIA_DATABASE_URL = url.toString();
    try {
      const app = buildApp({ logger: false });
      try {
        const key = `turn-${randomUUID()}`;
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001", "idempotency-key": key },
          payload: { message: "What is my balance?" },
        });
        assert.equal(response.statusCode, 200, response.body);
        // The reply is kept without the turn waiting for it; wait for the write to land.
        let rows: Array<{ reply_payload: string | null }> = [];
        for (let tries = 0; tries < 50; tries += 1) {
          rows = (
            await admin.query(
              `select reply_payload from ${schema}.idempotent_replies where idempotency_key = $1`,
              [key],
            )
          ).rows;
          if (rows[0]?.reply_payload) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(rows.length, 1, "the server's default store is the PostgreSQL one");
        assert.equal(rows[0]!.reply_payload, response.body);
      } finally {
        await app.close();
      }
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
      await admin.query(`drop schema ${schema} cascade`);
      await admin.end();
    }
  },
);

test("database unreachable: a turn with a key is refused with 503 and Retry-After, never run", async () => {
  // Port 1 refuses connections: the store cannot answer.
  const pool = new pg.Pool({
    connectionString: "postgres://nobody:x@127.0.0.1:1/none",
    connectionTimeoutMillis: 500,
  });
  pool.on("error", () => {});
  let composed = 0;
  await withTempDir("eunomia-idempotency-down-", async (dir) => {
    const app = buildApp({
      ...(await copyPaths(dir, "copy")),
      idempotentReplies: new PostgresIdempotentReplies(pool),
      onlineComposer: async () => {
        composed += 1;
        return "never";
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001", "idempotency-key": "turn-down-0001" },
        payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
      });
      assert.equal(response.statusCode, 503);
      assert.equal(response.headers["retry-after"], "5");
      const body = response.json() as { error: string; traceId: string; retryable: boolean };
      assert.equal(body.error, "idempotency store unavailable");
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

test("any other store error: a turn with a key is refused with 500, no Retry-After, never run", async () => {
  // A store that fails in a way that is not an unreachable database.
  const broken: IdempotentReplyStore = {
    begin: async () => {
      throw new Error('column "claim_id" does not exist');
    },
    finish: async () => {},
    abandon: async () => {},
  };
  let composed = 0;
  await withTempDir("eunomia-idempotency-broken-", async (dir) => {
    const app = buildApp({
      ...(await copyPaths(dir, "copy")),
      idempotentReplies: broken,
      onlineComposer: async () => {
        composed += 1;
        return "never";
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001", "idempotency-key": "turn-broken-01" },
        payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
      });
      assert.equal(response.statusCode, 500);
      assert.equal(response.headers["retry-after"], undefined);
      const body = response.json() as { error: string; traceId: string };
      assert.equal(body.error, "idempotency store failed");
      assert.match(body.traceId, /^[0-9a-f-]{36}$/);
      assert.equal(response.headers["x-trace-id"], body.traceId);
      assert.equal(composed, 0, "the turn was not run");
    } finally {
      await app.close();
    }
  });
});
