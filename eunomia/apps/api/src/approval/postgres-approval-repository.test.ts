import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ApprovalService } from "./service.js";
import { PostgresApprovalRepository } from "./postgres-approval-repository.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "approvals in Postgres: one pending request per key, decided once, run once",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const customerId = `customer-${randomUUID()}`;
    try {
      const repository = new PostgresApprovalRepository(pool);
      const service = new ApprovalService(repository, {
        executors: {
          run_projection_simulation: async () => ({ kind: "text", text: "ran" }) as never,
        },
      });
      const request = {
        customerId,
        actionType: "run_projection_simulation" as const,
        payload: {},
        idempotencyKey: "key-12345678",
      };
      const first = await service.createPending(request);
      // A double submit reuses the pending request, even from a second service (another server).
      const again = await new ApprovalService(repository).createPending(request);
      assert.equal(again.approvalId, first.approvalId);

      const decided = await service.decide({
        approvalId: first.approvalId,
        decision: "approved",
        decidedBy: "reviewer-a",
      });
      assert.equal(decided?.status, "approved");
      // A second reviewer's late decision does not overturn the first.
      const late = await new ApprovalService(repository).decide({
        approvalId: first.approvalId,
        decision: "rejected",
        decidedBy: "reviewer-b",
      });
      assert.equal(late?.decidedBy, "reviewer-a");
      const ran = await service.executeIfApproved(first.approvalId);
      assert.equal(ran?.status, "executed");
      assert.equal((await service.get(first.approvalId))?.status, "executed");
    } finally {
      // Only this test's customer: the local database may hold a developer's own.
      await pool.query("delete from approvals where customer_id = $1", [customerId]);
      await pool.end();
    }
  },
);

test(
  "approvals in Postgres: the reviewer queue lists live pending requests only, oldest first",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const customerId = `customer-${randomUUID()}`;
    try {
      const repository = new PostgresApprovalRepository(pool);
      const base = {
        customerId,
        actionType: "run_projection_simulation" as const,
        payload: {},
        status: "pending" as const,
      };
      const ids = { older: randomUUID(), newer: randomUUID(), expired: randomUUID() };
      await repository.insert({
        ...base,
        approvalId: ids.newer,
        idempotencyKey: "queue-newer-1",
        createdAt: "2026-12-23T11:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      await repository.insert({
        ...base,
        approvalId: ids.older,
        idempotencyKey: "queue-older-1",
        createdAt: "2026-12-23T10:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      await repository.insert({
        ...base,
        approvalId: ids.expired,
        idempotencyKey: "queue-expired-1",
        createdAt: "2026-12-23T09:00:00.000Z",
        expiresAt: "2026-12-23T09:30:00.000Z",
      });
      const listed = (await repository.listPending("2026-12-23T12:00:00.000Z", 10_000))
        .filter((r) => r.customerId === customerId)
        .map((r) => r.approvalId);
      assert.deepEqual(listed, [ids.older, ids.newer]);
    } finally {
      await pool.query("delete from approvals where customer_id = $1", [customerId]);
      await pool.end();
    }
  },
);

test(
  "approvals in Postgres: two servers running one approved action at once run it exactly once",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    // Two pools: two servers, each with its own connections to the one database.
    const pools = [
      new pg.Pool({ connectionString: databaseUrl }),
      new pg.Pool({ connectionString: databaseUrl }),
    ];
    const customerId = `customer-${randomUUID()}`;
    try {
      let runs = 0;
      const executors = {
        run_projection_simulation: async () => {
          runs += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { kind: "text", text: "ran" } as never;
        },
      };
      const services = pools.map(
        (pool) => new ApprovalService(new PostgresApprovalRepository(pool), { executors }),
      );
      const pending = await services[0]!.createPending({
        customerId,
        actionType: "run_projection_simulation",
        payload: {},
        idempotencyKey: "key-run-once-1",
      });
      const decided = await Promise.all(
        [0, 1].map((n) =>
          services[n]!.decideWithResult({
            approvalId: pending.approvalId,
            decision: "approved",
            decidedBy: `reviewer-${n}`,
          }),
        ),
      );
      assert.equal(decided.filter((d) => d.applied).length, 1, "one decision applied");
      const results = await Promise.all(
        [0, 1, 0, 1].map((n) => services[n]!.executeOnce(pending.approvalId)),
      );
      assert.equal(runs, 1, "the executor ran once");
      assert.equal(results.filter((r) => r.completed).length, 1);
      const final = await services[1]!.get(pending.approvalId);
      assert.equal(final?.status, "executed");
      assert.ok(final?.executionStartedAt);
    } finally {
      await pools[0]!.query("delete from approvals where customer_id = $1", [customerId]);
      await Promise.all(pools.map((pool) => pool.end()));
    }
  },
);

test(
  "approvals in Postgres: the result write needs the claim id; stuck requests are counted",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const customerId = `customer-${randomUUID()}`;
    try {
      const repository = new PostgresApprovalRepository(pool);
      const claimedAt = "2000-01-01T00:00:00.000Z";
      const record = {
        approvalId: randomUUID(),
        customerId,
        actionType: "run_projection_simulation" as const,
        payload: {},
        idempotencyKey: "key-claim-12345",
        createdAt: claimedAt,
        expiresAt: "2999-01-01T00:00:00.000Z",
        status: "executing" as const,
        executionStartedAt: claimedAt,
        executionClaimId: "claim-a",
      };
      // Count first: the database may already hold other executing rows (#240).
      const before = await repository.countExecutingBefore("2000-01-01T00:10:00.000Z");
      const beforeClaim = await repository.countExecutingBefore("1999-12-31T23:59:00.000Z");
      await repository.insert(record);
      // Counted as stuck before a time after its claim, not before its claim.
      assert.equal(await repository.countExecutingBefore("2000-01-01T00:10:00.000Z"), before + 1);
      assert.equal(await repository.countExecutingBefore("1999-12-31T23:59:00.000Z"), beforeClaim);

      const wrong = await repository.update(
        { ...record, status: "executed" },
        "executing",
        "claim-b",
      );
      assert.equal(wrong.applied, false);
      assert.equal(wrong.record.status, "executing");
      const right = await repository.update(
        { ...record, status: "executed" },
        "executing",
        "claim-a",
      );
      assert.equal(right.applied, true);
      assert.equal((await repository.get(record.approvalId))?.status, "executed");
    } finally {
      await pool.query("delete from approvals where customer_id = $1", [customerId]);
      await pool.end();
    }
  },
);

test(
  "approvals in Postgres: the stuck count reads the partial index on executing rows (issue #234)",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      const repository = new PostgresApprovalRepository(pool);
      await repository.ready();
      const index = await pool.query<{ indexdef: string }>(
        "select indexdef from pg_indexes where tablename = 'approvals' and indexname = 'approvals_executing'",
      );
      assert.equal(index.rows.length, 1, "the migration creates approvals_executing");
      assert.match(index.rows[0]!.indexdef, /WHERE \(status = 'executing'::text\)/);
      // Running the migration again (a server restart, or an older server) changes nothing.
      await new PostgresApprovalRepository(pool).ready();

      // The planner may use the index for the count. A tiny test table would
      // be scanned anyway, so sequential scans are switched off for this one
      // transaction only: the plan then shows whether the index can serve it.
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("set local enable_seqscan = off");
        const plan = await client.query<{ "QUERY PLAN": string }>(
          `explain select count(*) from approvals where status = 'executing'
             and (record->>'executionStartedAt' is null
                  or (record->>'executionStartedAt')::timestamptz < now())`,
        );
        const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
        assert.match(text, /approvals_executing/, text);
      } finally {
        await client.query("rollback");
        client.release();
      }
    } finally {
      await pool.end();
    }
  },
);
