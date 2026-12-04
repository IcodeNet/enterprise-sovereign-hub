import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresWriteRepository } from "./postgres-write-repository.js";
import type { WriteRecord } from "./store.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "writes in Postgres: of two servers pressing at once, one sends",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const record: WriteRecord = {
      writeId: randomUUID(),
      customerId: `customer-${randomUUID()}`,
      write: "giveNotice",
      traceId: "trace-pg",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "offered",
      options: [
        { accountId: "acc-1", account: "Bank · Notice", facts: {}, wholeMinorUnits: 100000 },
      ],
      undoable: false,
      attempts: 0,
    };
    try {
      const one = new PostgresWriteRepository(pool);
      const two = new PostgresWriteRepository(pool);
      await one.insert(record);
      const sending = { ...record, status: "sending" as const, accountId: "acc-1", attempts: 1 };
      const claims = await Promise.all([
        one.update(sending, { status: "offered", attempts: 0 }),
        two.update(sending, { status: "offered", attempts: 0 }),
      ]);
      assert.deepEqual([...claims].sort(), [false, true]);
      assert.equal((await two.get(record.writeId))?.status, "sending");
      assert.equal(await one.get(randomUUID()), null);
    } finally {
      await pool.query("delete from platform_writes where customer_id = $1", [record.customerId]);
      await pool.end();
    }
  },
);
