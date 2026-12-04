import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresHandoffChannel } from "./postgres-handoff-channel.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "handoffs in Postgres: the customer's words masked, a reference for them, newest first",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const customerId = `customer-${randomUUID()}`;
    try {
      const channel = new PostgresHandoffChannel(pool);
      const first = await channel.open({
        handoffId: randomUUID(),
        traceId: randomUUID(),
        customerId,
        kind: "complaint",
        cue: "complaint",
        message: "I want to complain, call me on 07700 900123",
        createdAt: "2026-11-06T10:00:00.000Z",
      });
      assert.doesNotMatch(first.message, /07700 900123/);
      await channel.open({
        handoffId: randomUUID(),
        traceId: randomUUID(),
        customerId,
        kind: "vulnerability",
        cue: "bereavement",
        message: "my husband died",
        createdAt: "2026-11-06T11:00:00.000Z",
      });
      const kept = await channel.forCustomer(customerId);
      assert.deepEqual(
        kept.map((r) => r.kind),
        ["vulnerability", "complaint"],
      );
      assert.equal(kept[1]?.reference, first.reference);
    } finally {
      // Only this test's customer: the local database may hold a developer's own.
      await pool.query("delete from handoffs where customer_id = $1", [customerId]);
      await pool.end();
    }
  },
);
