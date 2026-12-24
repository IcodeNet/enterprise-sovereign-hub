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
