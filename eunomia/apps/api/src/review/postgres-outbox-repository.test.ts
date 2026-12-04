import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresOutboxRepository } from "./postgres-outbox-repository.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "the outbox in Postgres: one entry per item, the latest score kept, never claimed twice",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const traceId = `trace-${randomUUID()}`;
    try {
      const outbox = new PostgresOutboxRepository(pool);
      const now = new Date("2026-11-06T10:00:00.000Z");
      const score = (value: number) => ({
        id: `customer-feedback-${traceId}`,
        traceId,
        name: "customer_feedback",
        value,
        dataType: "BOOLEAN" as const,
      });
      const first = await outbox.enqueue(
        { kind: "score", traceId, score: score(0) },
        randomUUID,
        now,
      );
      // A changed vote while the first waits: the same entry, the latest score.
      const again = await outbox.enqueue(
        { kind: "score", traceId, score: score(1) },
        randomUUID,
        now,
      );
      assert.equal(again, first);
      const queued = await outbox.enqueue({ kind: "feedback", traceId }, randomUUID, now);

      // Two servers flushing at once: each entry is claimed by one of them only.
      const [a, b] = await Promise.all([outbox.claimDue(now), outbox.claimDue(now)]);
      const mine = [...a, ...b].filter((e) => e.traceId === traceId);
      assert.deepEqual(mine.map((e) => e.id).sort(), [first, queued].sort());
      assert.equal(mine.find((e) => e.id === first)?.score?.value, 1);

      // A failed try waits; a delivered entry leaves.
      const failed = mine.find((e) => e.id === queued)!;
      await outbox.failed({ ...failed, attempts: 1, nextAttemptAt: "2026-11-06T10:00:30.000Z" });
      await outbox.delivered(first);
      assert.equal(await outbox.waiting(first), false);
      assert.equal(
        (await outbox.claimDue(now)).some((e) => e.id === queued),
        false,
      );
      const later = await outbox.claimDue(new Date("2026-11-06T10:01:00.000Z"));
      assert.equal(
        later.some((e) => e.id === queued),
        true,
      );
    } finally {
      // Only this test's entries: the local database may hold a developer's own.
      await pool.query("delete from review_outbox where trace_id = $1", [traceId]);
      await pool.end();
    }
  },
);
