/**
 * E08 (persistent storage and audit integrity) follow-up: what happens when
 * two copies of the API share one database and act at the same moment.
 *
 * Each test opens two separate connection pools, as two servers would, inside
 * a throwaway schema (a named area of the database), and fires many changes at
 * once from both. Nothing may be lost, counted twice, or decided twice:
 * - the policy audit log stays one unbroken hash chain;
 * - a customer's goal versions are 1, 2, 3, ... with exactly one in force;
 * - a conversation's turns are numbered 1, 2, 3, ... with none missing;
 * - the daily turn limit and the monthly spend total hold under a burst;
 * - an approval is decided once and its action runs once.
 *
 * Runs only with EUNOMIA_DATABASE_URL set.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { ApprovalService } from "../approval/service.js";
import { PostgresApprovalRepository } from "../approval/postgres-approval-repository.js";
import { PostgresConversationStore } from "../conversation/postgres-conversation-store.js";
import { PostgresGoalStore } from "../goals/postgres-goal-store.js";
import type { GoalInput } from "../goals/goal-store.js";
import { PostgresPolicyAuditStore } from "../policy-audit/postgres-policy-audit-store.js";
import { PostgresSpendLedger } from "../spend/postgres-spend-ledger.js";
import { PostgresHandoffChannel } from "../care/postgres-handoff-channel.js";
import { PostgresChallengeRepository } from "../challenge/postgres-challenge-repository.js";
import { PostgresPublicConversationStore } from "../platform/postgres-conversations.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { PostgresFeedbackStore } from "../review/postgres-feedback-store.js";
import { PostgresOutboxRepository } from "../review/postgres-outbox-repository.js";
import { PostgresTraceRepository } from "../trace/postgres-trace-repository.js";
import { PostgresWriteRepository } from "../writes/postgres-write-repository.js";

/** Every store that keeps its data in PostgreSQL; each creates its own tables on first use. */
const EVERY_STORE = [
  PostgresApprovalRepository,
  PostgresHandoffChannel,
  PostgresChallengeRepository,
  PostgresConversationStore,
  PostgresGoalStore,
  PostgresPublicConversationStore,
  PostgresPlatformKeyStore,
  PostgresPolicyAuditStore,
  PostgresFeedbackStore,
  PostgresOutboxRepository,
  PostgresSpendLedger,
  PostgresTraceRepository,
  PostgresWriteRepository,
];

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const skip = databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)";

/** How many changes each of the two "servers" sends at the same time. */
const BURST = 10;

/** Two pools on one fresh schema, as two servers on one database; always cleaned up. */
async function withTwoServers(run: (a: pg.Pool, b: pg.Pool) => Promise<void>): Promise<void> {
  const schema = `concurrency_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const url = new URL(databaseUrl ?? "");
  url.searchParams.set("options", `-c search_path=${schema}`);
  const pools: pg.Pool[] = [];
  try {
    await admin.query(`create schema ${schema}`);
    pools.push(new pg.Pool({ connectionString: url.toString() }));
    pools.push(new pg.Pool({ connectionString: url.toString() }));
    await run(pools[0]!, pools[1]!);
  } finally {
    await Promise.all(pools.map((pool) => pool.end()));
    await admin.query(`drop schema if exists ${schema} cascade`);
    await admin.end();
  }
}

/** n numbers 0..n-1, for building bursts. */
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const auditEntry = (n: number) =>
  ({
    traceId: `trace-${n}`,
    customerId: "customer-001",
    intent: "balance",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    decision: "allow",
    outcome: "reply_served",
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
    timestamp: "2026-11-06T10:00:00.000Z",
  }) as never;

test(
  "two servers starting together on an empty database both create their tables",
  { skip },
  async () => {
    await withTwoServers(async (a, b) => {
      // Both servers create every store's tables at the same moment. Without
      // the migration lock (shared/postgres-migrate.ts) one of them fails with a
      // duplicate-key error from PostgreSQL's own catalogue.
      await Promise.all(
        EVERY_STORE.flatMap((Store) => [a, b].map((pool) => new Store(pool).ready())),
      );
    });
  },
);

test(
  "the policy audit log stays one unbroken chain when two servers append at once",
  { skip },
  async () => {
    await withTwoServers(async (a, b) => {
      const [first, second] = [new PostgresPolicyAuditStore(a), new PostgresPolicyAuditStore(b)];
      await first.ready();
      await Promise.all(
        range(BURST * 2).map((n) => (n % 2 === 0 ? first : second).append(auditEntry(n))),
      );
      assert.deepEqual(await first.verify(), { entries: BURST * 2, brokenAt: null });
    });
  },
);

test("a customer's goal versions stay 1, 2, 3, ... with one in force", { skip }, async () => {
  await withTwoServers(async (a, b) => {
    const stores = [new PostgresGoalStore(a), new PostgresGoalStore(b)];
    await stores[0]!.ready();
    const goal: GoalInput = {
      purpose: "house_deposit",
      targetMinorUnits: 3_000_000, // £30,000, in pence
      targetDate: "2028-06-30",
      accessNeed: "within_3_months",
      riskProfile: "balanced",
      includeIsa: true,
      source: "stated",
    };
    await Promise.all(
      range(BURST * 2).map((n) =>
        stores[n % 2]!.set("customer-001", goal, "2026-11-04T10:00:00.000Z", randomUUID()),
      ),
    );
    const history = await stores[0]!.history("customer-001");
    assert.deepEqual(
      history.map((g) => g.version).sort((x, y) => x - y),
      range(BURST * 2).map((n) => n + 1),
    );
    assert.equal(history.filter((g) => g.endedBy === null).length, 1, "exactly one goal in force");
  });
});

test("a conversation's turns are numbered 1, 2, 3, ... with none lost", { skip }, async () => {
  await withTwoServers(async (a, b) => {
    const stores = [new PostgresConversationStore(a), new PostgresConversationStore(b)];
    await stores[0]!.ready();
    const conversationId = randomUUID();
    await Promise.all(
      range(BURST * 2).map((n) =>
        stores[n % 2]!.appendTurn(conversationId, "customer-001", {
          at: "2026-11-06T10:00:00.000Z",
          traceId: randomUUID(),
          userMessage: `question ${n}`,
          reply: "answer",
          intent: "balance",
          toolCalled: null,
          card: null,
          context: null,
        } as never),
      ),
    );
    const kept = await stores[1]!.get(conversationId);
    assert.deepEqual(
      kept?.turns.map((t) => t.turnNumber),
      range(BURST * 2).map((n) => n + 1),
    );
  });
});

test("the daily turn limit and the monthly spend total hold under a burst", { skip }, async () => {
  await withTwoServers(async (a, b) => {
    const ledgers = [new PostgresSpendLedger(a), new PostgresSpendLedger(b)];
    await ledgers[0]!.monthSpendGbp("2026-11");
    // A limit of 5 turns a day: of 20 at once, exactly 5 get through.
    const turnLimit = 5;
    const reserved = await Promise.all(
      range(BURST * 2).map((n) => ledgers[n % 2]!.reserveTurn("2026-11-06", "code:abc", turnLimit)),
    );
    assert.equal(reserved.filter(Boolean).length, turnLimit);
    // £1 each, 20 at once, against a £5 monthly ceiling: the total is exact,
    // and the "ceiling crossed" alert fires once, not once per server.
    const added = await Promise.all(
      range(BURST * 2).map((n) => ledgers[n % 2]!.addSpend("2026-11", 1, 5)),
    );
    assert.equal(await ledgers[0]!.monthSpendGbp("2026-11"), BURST * 2);
    assert.equal(added.filter((r) => r.crossed).length, 1);
  });
});

test("an approval is decided once and its action runs once", { skip }, async () => {
  await withTwoServers(async (a, b) => {
    let runs = 0;
    const executors = {
      run_projection_simulation: async () => {
        runs += 1;
        return { kind: "text", text: "ran" } as never;
      },
    };
    const services = [
      new ApprovalService(new PostgresApprovalRepository(a), { executors }),
      new ApprovalService(new PostgresApprovalRepository(b), { executors }),
    ];
    const pending = await services[0]!.createPending({
      customerId: "customer-001",
      actionType: "run_projection_simulation",
      payload: {},
      idempotencyKey: "key-12345678",
    });
    // Ten reviewers on two servers press approve or reject at the same moment.
    const decided = await Promise.all(
      range(BURST).map((n) =>
        services[n % 2]!.decide({
          approvalId: pending.approvalId,
          decision: n % 3 === 0 ? "rejected" : "approved",
          decidedBy: `reviewer-${n}`,
        }),
      ),
    );
    const winners = new Set(decided.map((d) => `${d?.status} by ${d?.decidedBy}`));
    assert.equal(
      winners.size,
      1,
      `every caller sees the same single decision, got ${[...winners]}`,
    );
    // Then both servers try to run it at once.
    await Promise.all(
      range(BURST).map((n) => services[n % 2]!.executeIfApproved(pending.approvalId)),
    );
    const final = await services[1]!.get(pending.approvalId);
    if (decided[0]?.status === "approved") {
      assert.deepEqual([final?.status, runs], ["executed", 1], "approved: run exactly once");
    } else {
      assert.equal(decided[0]?.status, "rejected");
      assert.deepEqual([final?.status, runs], ["rejected", 0], "rejected: never run");
    }
  });
});
