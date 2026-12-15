import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresApprovalRepository } from "../approval/postgres-approval-repository.js";
import { PostgresHandoffChannel } from "../care/postgres-handoff-channel.js";
import { PostgresConversationStore } from "../conversation/postgres-conversation-store.js";
import { PostgresFeedbackStore } from "../review/postgres-feedback-store.js";
import { PostgresIdempotentReplies } from "../shared/idempotent-replies.js";
import { PostgresRateLimiter } from "../shared/rate-limit.js";
import { PostgresTraceRepository } from "../trace/postgres-trace-repository.js";
import { TraceService } from "../trace/service.js";
import { eraseCustomer } from "./erase-customer.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;

/** One of each kind of row for a customer. */
async function seed(pool: pg.Pool, customerId: string) {
  const traceId = randomUUID();
  await new PostgresConversationStore(pool).appendTurn(randomUUID(), customerId, {
    at: "2026-11-06T10:00:00.000Z",
    traceId,
    userMessage: "What's my balance?",
    reply: "You have £157,500.00.",
    intent: "balance",
    toolCalled: "getAccountDetails",
  });
  await new TraceService(new PostgresTraceRepository(pool)).record({
    traceId,
    customerId,
    intent: "balance",
    replyChecks: [{ verifierId: "grounding-figures", passed: true }],
  });
  await new PostgresFeedbackStore(pool).upsert({
    customerId,
    traceId,
    rating: "down",
    updatedAt: "2026-11-06T10:01:00.000Z",
  });
  await new PostgresHandoffChannel(pool).open({
    handoffId: randomUUID(),
    traceId,
    customerId,
    kind: "complaint",
    cue: "complaint",
    message: "I want to complain",
    createdAt: "2026-11-06T10:02:00.000Z",
  });
  await new PostgresApprovalRepository(pool).insert({
    approvalId: randomUUID(),
    customerId,
    actionType: "run_projection_simulation",
    payload: {},
    idempotencyKey: `key-${randomUUID()}`,
    createdAt: "2026-11-06T10:03:00.000Z",
    expiresAt: "2026-11-06T11:03:00.000Z",
    status: "pending",
  });
  // A chat reply kept for an Idempotency-Key retry holds the customer's answer.
  const replies = new PostgresIdempotentReplies(pool);
  const begun = await replies.begin(customerId, `key-${randomUUID()}`, "fingerprint");
  if (begun.kind !== "run") throw new Error(`expected a fresh claim, got ${begun.kind}`);
  await replies.finish(begun.claim, {
    status: 200,
    headers: { "content-type": "application/json" },
    payload: '{"reply":"You have £157,500.00."}',
  });
  // The customer's rate-limit count names them, with the time of each recent turn.
  await new PostgresRateLimiter(pool, { maxPerWindow: 30, windowMs: 60_000 }, "customer").take(
    customerId,
  );
  // A platform key count under the same id is not the customer's: erasure must leave it.
  await new PostgresRateLimiter(pool, { maxPerWindow: 30, windowMs: 60_000 }, "platform_key").take(
    customerId,
  );
}

/** Rows of the platform-key scope under this id, which erasure keeps. */
async function keyRows(pool: pg.Pool, id: string): Promise<number> {
  const result = await pool.query<{ n: number }>(
    `select (select count(*) from rate_limit_windows where limit_scope = 'platform_key' and subject_id = $1)
          + (select count(*) from rate_limit_hits where limit_scope = 'platform_key' and subject_id = $1) as n`,
    [id],
  );
  return Number(result.rows[0]!.n);
}

test(
  "erasure: a dry run deletes nothing; then every table loses the customer, and only that customer",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const [me, other] = [`customer-${randomUUID()}`, `customer-${randomUUID()}`];
    try {
      await seed(pool, me);
      await seed(pool, other);
      const dry = await eraseCustomer(pool, me, { dryRun: true });
      assert.deepEqual(
        [
          dry.rows.conversations,
          dry.rows.traces,
          dry.rows.feedback,
          dry.rows.handoffs,
          dry.rows.approvals,
          dry.rows.idempotent_replies,
          dry.rows.rate_limit_windows,
          dry.rows.rate_limit_hits,
        ],
        [1, 1, 1, 1, 1, 1, 1, 1],
      );
      assert.equal(dry.langfuseTraces, 1);
      // Nothing was deleted by the dry run.
      assert.equal((await eraseCustomer(pool, me, { dryRun: true })).rows.traces, 1);

      const done = await eraseCustomer(pool, me, { dryRun: false });
      assert.equal(done.rows.conversations, 1);
      const left = await eraseCustomer(pool, me, { dryRun: true });
      assert.ok(
        Object.values(left.rows).every((n) => n === 0),
        JSON.stringify(left.rows),
      );
      // Turns and check verdicts went with their parents.
      const orphans = await pool.query(
        "select (select count(*) from trace_checks c left join traces t using (trace_id) where t.trace_id is null)::int as checks",
      );
      assert.equal(orphans.rows[0].checks, 0);
      // The other customer is untouched.
      const untouched = await eraseCustomer(pool, other, { dryRun: true });
      assert.equal(untouched.rows.conversations, 1);
      // Their kept Idempotency-Key reply survives too.
      assert.equal(untouched.rows.idempotent_replies, 1);
      // And their rate-limit count.
      assert.equal(untouched.rows.rate_limit_windows, 1);
      assert.equal(untouched.rows.rate_limit_hits, 1);
      // Only the customer scope is erased: the key-scope rows under the same id stay.
      assert.equal(await keyRows(pool, me), 2);
    } finally {
      await eraseCustomer(pool, other, { dryRun: false });
      await eraseCustomer(pool, me, { dryRun: false });
      await pool.query("delete from rate_limit_hits where subject_id = any($1)", [[me, other]]);
      await pool.query("delete from rate_limit_windows where subject_id = any($1)", [[me, other]]);
      await pool.end();
    }
  },
);
