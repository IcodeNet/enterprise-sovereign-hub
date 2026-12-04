import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresSpendLedger } from "./postgres-spend-ledger.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "spend counts in Postgres: never past the daily allowance even at once, the ceiling crossed once",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const principal = `code-${randomUUID()}`;
    const month = `test-${randomUUID()}`;
    try {
      const ledger = new PostgresSpendLedger(pool);
      // Ten requests at once for an allowance of three: exactly three get a paid turn.
      const taken = await Promise.all(
        Array.from({ length: 10 }, () => ledger.reserveTurn("2026-11-06", principal, 3)),
      );
      assert.equal(taken.filter(Boolean).length, 3);
      assert.equal(await ledger.reserveTurn("2026-11-06", principal, 0), false);

      const first = await ledger.addSpend(month, 2, 3);
      const second = await ledger.addSpend(month, 1.5, 3);
      const third = await ledger.addSpend(month, 1, 3);
      assert.deepEqual([first.crossed, second.crossed, third.crossed], [false, true, false]);
      assert.equal(await ledger.monthSpendGbp(month), 4.5);
    } finally {
      // Only this test's rows: the local database may hold a developer's own.
      await pool.query("delete from spend_turns where principal_id = $1", [principal]);
      await pool.query("delete from spend_months where month = $1", [month]);
      await pool.end();
    }
  },
);
