import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import test from "node:test";
import pg from "pg";
import { buildApp } from "../server.js";
import {
  MemoryInboundReplayGuard,
  PostgresInboundReplayGuard,
  type InboundReplayGuard,
} from "./inbound-replay.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const needsDatabase = {
  skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)",
};
const SECRET = "test-channel-secret";
const CONFIG = {
  channelSecret: SECRET,
  channelCustomersJson: '{"telegram-bot-1":["customer-001"]}',
  maxSignatureAgeSeconds: 300,
};

function signedInbound(externalMessageId: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return signedInboundAt(externalMessageId, timestamp);
}

function signedInboundAt(externalMessageId: string, timestamp: string) {
  const fields = [
    ["channel", "telegram"],
    ["channelId", "telegram-bot-1"],
    ["customerId", "customer-001"],
    ["message", "hello"],
    ["externalMessageId", externalMessageId],
    ["timestamp", timestamp],
  ];
  const signature = createHmac("sha256", SECRET)
    .update(fields.map(([n, v]) => `${n}:${Buffer.byteLength(v!, "utf8")}:${v}`).join("|"))
    .digest("hex");
  return {
    method: "POST" as const,
    url: "/v1/inbound/telegram",
    headers: {
      "channel-id": "telegram-bot-1",
      "channel-signature": signature,
      "channel-timestamp": timestamp,
      "content-type": "application/json",
    },
    payload: { customerId: "customer-001", message: "hello", externalMessageId },
  };
}

const MINUTE_MS = 60_000;
const id = () => `replay-test:${randomUUID()}`;

/** Waits (up to a second) until the id is gone from the table; true when it went. */
async function removedSoon(pool: pg.Pool, key: string): Promise<boolean> {
  for (let tries = 0; tries < 50; tries += 1) {
    const result = await pool.query("select 1 from inbound_replay_keys where replay_key = $1", [
      key,
    ]);
    if ((result.rowCount ?? 0) === 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

async function isKept(pool: pg.Pool, key: string): Promise<boolean> {
  const result = await pool.query("select 1 from inbound_replay_keys where replay_key = $1", [key]);
  return (result.rowCount ?? 0) === 1;
}

/** Puts a message id in the table as claimed by another copy an hour ago, and never swept since. */
async function insertRunOut(pool: pg.Pool, key: string): Promise<void> {
  await pool.query(
    "insert into inbound_replay_keys (replay_key, expires_at) values ($1, now() - interval '1 hour')",
    [key],
  );
}

test("memory replay guard: refuses a replay, accepts it again once forgotten or run out", async () => {
  const guard = new MemoryInboundReplayGuard();
  const key = `replay-test:${randomUUID()}`;
  assert.equal(await guard.claim(key, 1_000_000, MINUTE_MS), true, "first sight is accepted");
  assert.equal(await guard.claim(key, 1_000_500, MINUTE_MS), false, "a replay is refused");
  assert.equal(await guard.claim(key, 1_060_000, MINUTE_MS), true, "a run-out claim is taken over");
  await guard.forget(key);
  assert.equal(await guard.claim(key, 1_060_001, MINUTE_MS), true, "a forgotten id is accepted");
});

test(
  "two API copies on one database share the replay check: a message one ran, the other refuses",
  needsDatabase,
  async () => {
    // Two pools, as two processes would have; each copy has its own guard.
    const pools = [
      new pg.Pool({ connectionString: databaseUrl }),
      new pg.Pool({ connectionString: databaseUrl }),
    ];
    const apps = pools.map((pool) =>
      buildApp({
        inboundRouteConfig: CONFIG,
        inboundReplayGuard: new PostgresInboundReplayGuard(pool),
      }),
    );
    const externalMessageId = `copies-${randomUUID()}`;
    try {
      const first = await apps[0]!.inject(signedInbound(externalMessageId));
      assert.equal(first.statusCode, 200, first.body);
      const replay = await apps[1]!.inject(signedInbound(externalMessageId));
      assert.equal(replay.statusCode, 409);
      assert.deepEqual(replay.json(), { error: "duplicate external message" });
      const fresh = await apps[1]!.inject(signedInbound(`copies-${randomUUID()}`));
      assert.equal(fresh.statusCode, 200, fresh.body);
    } finally {
      await Promise.all(apps.map((app) => app.close()));
      await pools[0]!.query("delete from inbound_replay_keys where replay_key like $1", [
        "telegram:telegram-bot-1:customer-001:copies-%",
      ]);
      await Promise.all(pools.map((pool) => pool.end()));
    }
  },
);

test(
  "Postgres replay guard: two copies claim, forget and take over the same ids; a race has one winner",
  needsDatabase,
  async () => {
    const pools = [
      new pg.Pool({ connectionString: databaseUrl }),
      new pg.Pool({ connectionString: databaseUrl }),
    ];
    const [a, b] = pools.map((pool) => new PostgresInboundReplayGuard(pool));
    try {
      const key = `replay-test:${randomUUID()}`;
      assert.equal(await a!.claim(key, Date.now(), MINUTE_MS), true, "first sight is accepted");
      assert.equal(await b!.claim(key, Date.now(), MINUTE_MS), false, "a replay is refused");
      await a!.forget(key);
      assert.equal(await b!.claim(key, Date.now(), MINUTE_MS), true, "a forgotten id is accepted");
      const runOut = `replay-test:${randomUUID()}`;
      await insertRunOut(pools[0]!, runOut);
      assert.equal(
        await b!.claim(runOut, Date.now(), MINUTE_MS),
        true,
        "a run-out id is taken over",
      );
      assert.equal(await a!.claim(runOut, Date.now(), MINUTE_MS), false, "and then refused again");
      // Ten claims of one id at once, from both copies: exactly one is accepted.
      const raced = `replay-test:${randomUUID()}`;
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          (i % 2 === 0 ? a! : b!).claim(raced, Date.now(), MINUTE_MS),
        ),
      );
      assert.equal(results.filter(Boolean).length, 1);
    } finally {
      await pools[0]!.query(
        "delete from inbound_replay_keys where replay_key like 'replay-test:%'",
      );
      await Promise.all(pools.map((pool) => pool.end()));
    }
  },
);

test("Postgres replay guard: run-out ids are removed, live ones kept", needsDatabase, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const guard = new PostgresInboundReplayGuard(pool);
  const old = `replay-test:${randomUUID()}`;
  const live = `replay-test:${randomUUID()}`;
  try {
    await guard.claim(live, Date.now(), MINUTE_MS);
    await insertRunOut(pool, old);
    assert.ok((await guard.removeExpired()) >= 1);
    const left = await pool.query<{ replay_key: string }>(
      "select replay_key from inbound_replay_keys where replay_key = any($1)",
      [[old, live]],
    );
    assert.deepEqual(
      left.rows.map((row) => row.replay_key),
      [live],
    );
  } finally {
    await pool.query("delete from inbound_replay_keys where replay_key = any($1)", [[old, live]]);
    await pool.end();
  }
});

test(
  "Postgres replay guard: the first claim of a minute also sweeps run-out ids",
  needsDatabase,
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const old = `replay-test:${randomUUID()}`;
    try {
      await insertRunOut(pool, old);
      // A new server's first claim sweeps without being awaited; wait for the delete to land.
      await new PostgresInboundReplayGuard(pool).claim(
        `replay-test:${randomUUID()}`,
        Date.now(),
        MINUTE_MS,
      );
      assert.ok(await removedSoon(pool, old));
    } finally {
      await pool.query("delete from inbound_replay_keys where replay_key like 'replay-test:%'");
      await pool.end();
    }
  },
);

test(
  "Postgres replay guard: ids run out by the database's clock, so a copy whose clock is wrong neither lets a replay through nor sweeps a live id",
  needsDatabase,
  async () => {
    const pools = [
      new pg.Pool({ connectionString: databaseUrl }),
      new pg.Pool({ connectionString: databaseUrl }),
    ];
    const [a, b] = pools.map((pool) => new PostgresInboundReplayGuard(pool));
    const keep = 5 * MINUTE_MS;
    try {
      // A copy whose clock is 10 minutes slow claims an id for 5 minutes.
      const slow = id();
      assert.equal(await a!.claim(slow, Date.now() - 10 * MINUTE_MS, keep), true);
      // A copy on the right time still refuses the replay: the database says 5 minutes are left.
      assert.equal(
        await b!.claim(slow, Date.now(), keep),
        false,
        "a slow clock did not shorten the keep time",
      );

      // An id claimed a moment ago is refused by a copy whose clock is 6 minutes fast.
      const fast = id();
      assert.equal(await a!.claim(fast, Date.now(), keep), true);
      assert.equal(
        await b!.claim(fast, Date.now() + 6 * MINUTE_MS, keep),
        false,
        "a fast clock did not take a live id over",
      );

      // A new copy whose clock is 6 minutes fast sweeps on its first claim: only run-out ids go.
      const live = id();
      const old = id();
      assert.equal(await a!.claim(live, Date.now(), keep), true);
      await insertRunOut(pools[0]!, old);
      await new PostgresInboundReplayGuard(pools[1]!).claim(id(), Date.now() + 6 * MINUTE_MS, keep);
      assert.ok(await removedSoon(pools[0]!, old), "the sweep ran");
      assert.ok(await isKept(pools[0]!, live), "a fast clock did not sweep a live id");
    } finally {
      await pools[0]!.query(
        "delete from inbound_replay_keys where replay_key like 'replay-test:%'",
      );
      await Promise.all(pools.map((pool) => pool.end()));
    }
  },
);

test("database unreachable: the inbound message is refused with 503 and Retry-After, never run", async () => {
  // Port 1 refuses connections: the replay check cannot answer.
  const pool = new pg.Pool({
    connectionString: "postgres://nobody:x@127.0.0.1:1/none",
    connectionTimeoutMillis: 500,
  });
  pool.on("error", () => {});
  const app = buildApp({
    inboundRouteConfig: CONFIG,
    inboundReplayGuard: new PostgresInboundReplayGuard(pool),
  });
  try {
    const response = await app.inject(signedInbound(`down-${randomUUID()}`));
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["retry-after"], "5");
    const body = response.json() as { error: string; traceId: string };
    assert.equal(body.error, "replay check unavailable");
    assert.match(body.traceId, /^[0-9a-f-]{36}$/);
  } finally {
    await app.close();
    await pool.end();
  }
});

test("a replay store error other than an unreachable database answers the generic 500, not 503", async () => {
  // pg's own error for a missing table (SQLSTATE 42P01): a fault a retry does not fix.
  const broken: InboundReplayGuard = {
    claim: async () => {
      throw Object.assign(
        new pg.DatabaseError('relation "inbound_replay_keys" does not exist', 0, "error"),
        { code: "42P01" },
      );
    },
    forget: async () => {},
  };
  const logLines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logLines.push(...chunk.toString("utf8").split("\n").filter(Boolean));
      done();
    },
  });
  const app = buildApp({
    inboundRouteConfig: CONFIG,
    inboundReplayGuard: broken,
    logger: { level: "error", stream: logStream },
  });
  try {
    const response = await app.inject(signedInbound(`broken-${randomUUID()}`));
    assert.equal(response.statusCode, 500, response.body);
    assert.equal(response.headers["retry-after"], undefined);
    assert.notEqual(response.json().error, "replay check unavailable");
    // One failure, one error line: the generic handler logs it, the route does not as well.
    const storeErrorLines = logLines.filter((line) => line.includes("inbound_replay_keys"));
    assert.equal(storeErrorLines.length, 1, storeErrorLines.join("\n"));
  } finally {
    await app.close();
  }
});

test(
  "a server started with a database keeps the inbound replay check in PostgreSQL",
  needsDatabase,
  async () => {
    // No inboundReplayGuard given: the server picks the store from EUNOMIA_DATABASE_URL.
    const app = buildApp({ inboundRouteConfig: CONFIG });
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const externalMessageId = `wiring-${randomUUID()}`;
    const replayKey = `telegram:telegram-bot-1:customer-001:${externalMessageId}`;
    try {
      const first = await app.inject(signedInbound(externalMessageId));
      assert.equal(first.statusCode, 200, first.body);
      const stored = await pool.query("select 1 from inbound_replay_keys where replay_key = $1", [
        replayKey,
      ]);
      assert.equal(stored.rowCount, 1, "the message id is kept in the shared table");
    } finally {
      await app.close();
      await pool.query("delete from inbound_replay_keys where replay_key = $1", [replayKey]);
      await pool.end();
    }
  },
);

test("a message id is still refused just inside the 5-minute signature window", async (t) => {
  // A whole second, so the signed timestamp (in seconds) is exactly the moment of sending.
  const sentAtMs = 1_900_000_000_000;
  t.mock.timers.enable({ apis: ["Date"], now: sentAtMs });
  const app = buildApp({
    inboundRouteConfig: CONFIG,
    inboundReplayGuard: new MemoryInboundReplayGuard(),
  });
  try {
    const request = signedInboundAt(`window-${randomUUID()}`, String(sentAtMs / 1000));
    const first = await app.inject(request);
    assert.equal(first.statusCode, 200, first.body);
    // One millisecond before the signature becomes too old: still a replay.
    t.mock.timers.setTime(sentAtMs + CONFIG.maxSignatureAgeSeconds * 1000 - 1);
    const replay = await app.inject(request);
    assert.equal(replay.statusCode, 409, replay.body);
    assert.deepEqual(replay.json(), { error: "duplicate external message" });
  } finally {
    await app.close();
  }
});
