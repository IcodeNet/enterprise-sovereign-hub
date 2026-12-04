import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresTraceRepository } from "./postgres-trace-repository.js";
import { TraceService } from "./service.js";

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
