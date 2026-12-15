import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresTraceRepository } from "./postgres-trace-repository.js";
import { TraceService } from "./service.js";
import type { TraceRecord } from "./store.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "traces in Postgres: kept once, every check verdict a row of its own, latencies for the picker",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const traceId = randomUUID();
    try {
      const service = new TraceService(new PostgresTraceRepository(pool));
      const first = await service.record({
        traceId,
        customerId: "customer-001",
        intent: "balance",
        latencyMs: 812,
        model: "gpt-6-luna",
        replyChecks: [
          { verifierId: "grounding-figures", passed: true },
          { verifierId: "answer-completeness", passed: false },
        ],
      });
      // The same trace again keeps the first, as the file store does.
      const again = await service.record({ traceId, customerId: "customer-001", intent: "faq" });
      assert.equal(again.intent, "balance");
      assert.equal(first.createdAt, again.createdAt);
      assert.equal(await service.belongsToCustomer(traceId, "customer-001"), true);
      assert.equal(await service.belongsToCustomer(traceId, "customer-002"), false);
      const checks = await pool.query(
        "select verifier_id, passed from trace_checks where trace_id = $1 order by verifier_id",
        [traceId],
      );
      assert.deepEqual(
        checks.rows.map((r) => [r.verifier_id, r.passed]),
        [
          ["answer-completeness", false],
          ["grounding-figures", true],
        ],
      );
      const latencies = await new PostgresTraceRepository(pool).modelLatencies();
      assert.ok(latencies.some((l) => l.model === "gpt-6-luna" && l.latencyMs === 812));
    } finally {
      // Only this test's trace: the local database may hold a developer's own.
      await pool.query("delete from traces where trace_id = $1", [traceId]);
      await pool.end();
    }
  },
);

/**
 * The trace write as it was before E11 doc 21 item 2: one statement per round
 * trip (`begin`, the trace, each check verdict, `commit`). Kept here only to
 * prove the one-statement write stores exactly the same rows.
 */
async function insertOnceOneStatementAtATime(pool: pg.Pool, record: TraceRecord) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const inserted = await client.query(
      `insert into traces (trace_id, customer_id, intent, outcome, model, latency_ms, created_at, record)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (trace_id) do nothing`,
      [
        record.traceId,
        record.customerId,
        record.intent,
        record.outcome,
        record.model,
        Math.round(record.latencyMs),
        record.createdAt,
        JSON.stringify(record),
      ],
    );
    if ((inserted.rowCount ?? 0) === 0) {
      await client.query("rollback");
      return;
    }
    for (const check of record.replyChecks ?? []) {
      await client.query(
        "insert into trace_checks (trace_id, verifier_id, passed) values ($1, $2, $3) on conflict do nothing",
        [record.traceId, check.verifierId, check.passed],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** A pool that writes down the text of every statement any of its connections sends. */
function countingPool(connectionString: string) {
  const pool = new pg.Pool({ connectionString });
  const statements: string[] = [];
  pool.on("connect", (client) => {
    const send = client.query.bind(client) as (...args: unknown[]) => unknown;
    client.query = ((...args: unknown[]) => {
      const first = args[0];
      statements.push(typeof first === "string" ? first : String((first as { text: string }).text));
      return send(...args);
    }) as typeof client.query;
  });
  return { pool, statements };
}

function sampleRecord(traceId: string, replyChecks: TraceRecord["replyChecks"]): TraceRecord {
  return {
    traceId,
    turnId: traceId,
    customerId: "customer-001",
    intent: "balance",
    outcome: "reply_served",
    latencyMs: 812.6,
    model: "gpt-6-luna",
    toolName: null,
    policyDecision: null,
    degradationReason: null,
    classifierPrimaryAttempted: null,
    classifierPrimaryAttempts: null,
    classifierFallbackUsed: null,
    errorClass: null,
    tokensIn: null,
    tokensOut: null,
    ...(replyChecks ? { replyChecks } : {}),
    createdAt: "2026-12-15T10:00:00.000Z",
  };
}

/** The stored rows of one trace, with its id taken out so two traces can be compared. */
async function storedRows(pool: pg.Pool, traceId: string) {
  const traces = await pool.query(
    `select customer_id, intent, outcome, model, latency_ms, created_at, record, schema_version
     from traces where trace_id = $1`,
    [traceId],
  );
  const checks = await pool.query(
    "select verifier_id, passed from trace_checks where trace_id = $1 order by verifier_id",
    [traceId],
  );
  return {
    traces: traces.rows.map((row) => ({
      ...row,
      record: { ...row.record, traceId: "-", turnId: "-" },
    })),
    checks: checks.rows,
  };
}

const CHECK_CASES: Array<[string, TraceRecord["replyChecks"]]> = [
  ["no reply checks", undefined],
  ["an empty list of reply checks", []],
  ["one reply check", [{ verifierId: "grounding-figures", passed: true }]],
  [
    "many reply checks, one verifier twice (the first verdict is kept)",
    [
      { verifierId: "grounding-figures", passed: true },
      { verifierId: "answer-completeness", passed: false },
      { verifierId: "tone", passed: true },
      { verifierId: "grounding-figures", passed: false },
    ],
  ],
];

test(
  "a trace write stores exactly the rows the one-statement-at-a-time write stored",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const ids: string[] = [];
    try {
      const repository = new PostgresTraceRepository(pool);
      await repository.ready();
      for (const [name, checks] of CHECK_CASES) {
        const before = randomUUID();
        const after = randomUUID();
        ids.push(before, after);
        await insertOnceOneStatementAtATime(pool, sampleRecord(before, checks));
        const kept = await repository.insertOnce(sampleRecord(after, checks));
        assert.equal(kept.inserted, true, name);
        assert.deepEqual(kept.record, sampleRecord(after, checks), name);
        const expected = await storedRows(pool, before);
        assert.equal(expected.traces.length, 1, name);
        assert.deepEqual(await storedRows(pool, after), expected, name);
      }
    } finally {
      await pool.query("delete from traces where trace_id = any($1)", [ids]);
      await pool.end();
    }
  },
);

test(
  "a trace id already kept: nothing changes and the kept record comes back, not inserted",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const traceId = randomUUID();
    try {
      const repository = new PostgresTraceRepository(pool);
      const first = sampleRecord(traceId, [{ verifierId: "grounding-figures", passed: true }]);
      assert.equal((await repository.insertOnce(first)).inserted, true);
      const stored = await storedRows(pool, traceId);
      const second = {
        ...sampleRecord(traceId, [{ verifierId: "tone", passed: false }]),
        intent: "faq",
        createdAt: "2026-12-15T11:00:00.000Z",
      };
      const again = await repository.insertOnce(second);
      assert.equal(again.inserted, false);
      assert.deepEqual(again.record, first);
      assert.deepEqual(await storedRows(pool, traceId), stored, "no row added or changed");
    } finally {
      await pool.query("delete from traces where trace_id = $1", [traceId]);
      await pool.end();
    }
  },
);

test(
  "a trace write that fails keeps nothing, not even the trace row",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const traceId = randomUUID();
    try {
      const repository = new PostgresTraceRepository(pool);
      const broken = sampleRecord(traceId, [
        { verifierId: "grounding-figures", passed: true },
        { verifierId: null as unknown as string, passed: false },
      ]);
      await assert.rejects(repository.insertOnce(broken), /null value/);
      const rows = await pool.query("select 1 from traces where trace_id = $1", [traceId]);
      assert.equal(rows.rowCount, 0);
    } finally {
      await pool.query("delete from traces where trace_id = $1", [traceId]);
      await pool.end();
    }
  },
);

/** E11, doc 21 section 4, item 2: a trace write is one statement, so one round trip. */
const STATEMENTS_PER_TRACE_WRITE = 1;

test(
  "a trace write, new or repeated, with or without checks, is one statement",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const { pool, statements } = countingPool(databaseUrl!);
    const ids = [randomUUID(), randomUUID()];
    try {
      const repository = new PostgresTraceRepository(pool);
      await repository.ready();
      const service = new TraceService(repository);
      const writes = [
        { traceId: ids[0]!, customerId: "customer-001", intent: "balance" },
        {
          traceId: ids[1]!,
          customerId: "customer-001",
          intent: "balance",
          replyChecks: [
            { verifierId: "grounding-figures", passed: true },
            { verifierId: "answer-completeness", passed: false },
            { verifierId: "tone", passed: true },
          ],
        },
        // The same trace again: the conflict path.
        { traceId: ids[1]!, customerId: "customer-001", intent: "faq" },
      ];
      for (const write of writes) {
        statements.length = 0;
        await service.record(write);
        assert.equal(statements.length, STATEMENTS_PER_TRACE_WRITE, statements.join("\n---\n"));
      }
    } finally {
      await pool.query("delete from traces where trace_id = any($1)", [ids]);
      await pool.end();
    }
  },
);
