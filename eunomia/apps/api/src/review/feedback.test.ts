import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { FeedbackService, sampledForReview, type FeedbackRecord } from "./feedback.js";
import { ReviewOutbox, type OutboxEntry } from "./review-outbox.js";
import type { QueueKind, ReviewQueues, TraceScore } from "./review-queues.js";

function memory<T>(): JsonRecordStore<T> & { rows: T[] } {
  const store = {
    rows: [] as T[],
    list: async () => structuredClone(store.rows),
    save: async (rows: T[]) => {
      store.rows = structuredClone(rows);
    },
  };
  return store;
}

function setUp() {
  const scores: TraceScore[] = [];
  const queued: Array<[QueueKind, string]> = [];
  const queues: ReviewQueues = {
    addTrace: async (kind, traceId) => void queued.push([kind, traceId]),
    addScore: async (score) => void scores.push(score),
  };
  let n = 0;
  const outbox = new ReviewOutbox({
    store: memory<OutboxEntry>(),
    queues,
    log: { error() {} },
    newId: () => `id-${(n += 1)}`,
  });
  const store = memory<FeedbackRecord>();
  return { feedback: new FeedbackService({ store, outbox }), store, scores, queued };
}

/** Trace ids picked so one is in the 10% thumbs-up sample and one is not. */
const ids = Array.from(
  { length: 40 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
);
const sampledId = ids.find(sampledForReview)!;
const unsampledId = ids.find((id) => !sampledForReview(id))!;

test("a thumbs-down is scored 0 and goes to the feedback queue; its comment is masked", async () => {
  const { feedback, scores, queued } = setUp();
  await feedback.submit({
    customerId: "customer-001",
    traceId: unsampledId,
    rating: "down",
    comment: "wrong, email me at alex@example.com",
  });
  assert.deepEqual(
    scores.map((s) => [s.name, s.value, s.dataType]),
    [["customer_feedback", 0, "BOOLEAN"]],
  );
  assert.doesNotMatch(scores[0]?.comment ?? "", /alex@example\.com/);
  assert.deepEqual(queued, [["feedback", unsampledId]]);
});

test("a thumbs-up is scored 1 and queued only when in the 10% sample", async () => {
  const one = setUp();
  await one.feedback.submit({ customerId: "customer-001", traceId: unsampledId, rating: "up" });
  assert.equal(one.scores[0]?.value, 1);
  assert.deepEqual(one.queued, []);
  const two = setUp();
  await two.feedback.submit({ customerId: "customer-001", traceId: sampledId, rating: "up" });
  assert.deepEqual(two.queued, [["feedback", sampledId]]);
  // Roughly one in ten across many ids.
  const rate = Array.from({ length: 2000 }, (_, i) => sampledForReview(`trace-${i}`)).filter(
    Boolean,
  ).length;
  assert.ok(rate > 150 && rate < 250, `sampled ${rate} of 2000`);
});

test("changing a vote keeps one record and rewrites the same score", async () => {
  const { feedback, store, scores } = setUp();
  await feedback.submit({ customerId: "customer-001", traceId: unsampledId, rating: "up" });
  await feedback.submit({ customerId: "customer-001", traceId: unsampledId, rating: "down" });
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.rating, "down");
  assert.equal(new Set(scores.map((s) => s.id)).size, 1, "one score id per turn");
  assert.deepEqual(
    scores.map((s) => s.value),
    [1, 0],
  );
});

test("a thumbs-down reason is its own categorical score, queued once, reset by a thumbs-up", async () => {
  const { feedback, store, scores, queued } = setUp();
  const vote = (rating: "up" | "down", reason?: "wrong_figure") =>
    feedback.submit({
      customerId: "customer-001",
      traceId: unsampledId,
      rating,
      ...(reason ? { reason } : {}),
    });
  await vote("down");
  await vote("down", "wrong_figure");
  assert.equal(store.rows[0]?.reason, "wrong_figure");
  assert.deepEqual(queued, [["feedback", unsampledId]], "adding a reason does not queue twice");
  await vote("up");
  assert.equal(store.rows[0]?.reason, undefined);
  assert.deepEqual(
    scores
      .filter((s) => s.name === "customer_feedback_reason")
      .map((s) => [s.id, s.value, s.dataType]),
    [
      [`customer-feedback-reason-${unsampledId}`, "wrong_figure", "CATEGORICAL"],
      [`customer-feedback-reason-${unsampledId}`, "none", "CATEGORICAL"],
    ],
  );
});

test("nobody can vote on another customer's turn", async () => {
  await withTempDir("eunomia-feedback-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      feedbackStorePath: join(dir, "feedback.json"),
    });
    try {
      const turn = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "What is my balance?" },
      });
      const traceId = (turn.json() as { traceId: string }).traceId;
      const vote = (token: string) =>
        app.inject({
          method: "POST",
          url: "/v1/feedback",
          headers: { authorization: `Bearer ${token}` },
          payload: { traceId, rating: "down" },
        });
      assert.equal((await vote("demo-customer-002")).statusCode, 404);
      assert.equal((await vote("demo-customer-001")).statusCode, 200);
      const withReason = (payload: object) =>
        app.inject({
          method: "POST",
          url: "/v1/feedback",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { traceId, ...payload },
        });
      assert.equal((await withReason({ rating: "down", reason: "unclear" })).statusCode, 200);
      assert.equal((await withReason({ rating: "up", reason: "unclear" })).statusCode, 400);
      assert.equal((await withReason({ rating: "down", reason: "made-up" })).statusCode, 400);
    } finally {
      await app.close();
    }
  });
});

const feedbackDatabaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "votes kept in Postgres: the latest vote per customer and turn wins, and the replaced one is returned",
  { skip: feedbackDatabaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const { default: pg } = await import("pg");
    const { randomUUID } = await import("node:crypto");
    const { PostgresFeedbackStore } = await import("./postgres-feedback-store.js");
    const pool = new pg.Pool({ connectionString: feedbackDatabaseUrl });
    const traceId = randomUUID();
    try {
      const store = new PostgresFeedbackStore(pool);
      const feedback = new FeedbackService({ store, outbox: null });
      await feedback.submit({
        customerId: "customer-001",
        traceId,
        rating: "down",
        reason: "wrong_figure",
      });
      await feedback.submit({ customerId: "customer-001", traceId, rating: "up" });
      const votes = await store.forTrace(traceId);
      assert.deepEqual(
        votes.map((v) => [v.rating, v.reason ?? null]),
        [["up", null]],
      );
      assert.ok(votes[0]!.createdAt <= votes[0]!.updatedAt);
    } finally {
      // Only this test's vote: the local database may hold a developer's own.
      await pool.query("delete from feedback where trace_id = $1", [traceId]);
      await pool.end();
    }
  },
);
