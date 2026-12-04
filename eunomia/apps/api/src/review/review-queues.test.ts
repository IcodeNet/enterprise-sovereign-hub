import assert from "node:assert/strict";
import test from "node:test";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { challengeReference } from "../routes/challenge.js";
import { HttpStatusError } from "../shared/retry.js";
import {
  MAX_OUTBOX_ATTEMPTS,
  outboxWaitMs,
  ReviewOutbox,
  type OutboxEntry,
} from "./review-outbox.js";
import { LangfuseReviewQueues, type ReviewQueues } from "./review-queues.js";

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });

/** A fake Langfuse holding score configs, queues and items, answering like the real API. */
function fakeLangfuse() {
  const state = {
    configs: [] as Array<{ id: string; name: string; categories?: unknown }>,
    queues: [] as Array<{ id: string; name: string; scoreConfigIds: string[] }>,
    items: [] as Array<{ queueId: string; objectId: string; objectType: string }>,
    calls: [] as string[],
  };
  const fetchImpl = (async (url: string, init: { method: string; body?: string }) => {
    const path = new URL(url).pathname;
    state.calls.push(`${init.method} ${path}`);
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (path === "/api/public/score-configs" && init.method === "GET")
      return json({ data: state.configs });
    if (path === "/api/public/score-configs") {
      const config = {
        id: `cfg-${state.configs.length + 1}`,
        name: String(body.name),
        categories: body.categories,
      };
      state.configs.push(config);
      return json(config);
    }
    if (path === "/api/public/annotation-queues" && init.method === "GET")
      return json({ data: state.queues });
    if (path === "/api/public/annotation-queues") {
      const queue = {
        id: `q-${state.queues.length + 1}`,
        name: String(body.name),
        scoreConfigIds: body.scoreConfigIds as string[],
      };
      state.queues.push(queue);
      return json(queue);
    }
    const item = /^\/api\/public\/annotation-queues\/([^/]+)\/items$/.exec(path);
    if (item) {
      state.items.push({
        queueId: item[1]!,
        objectId: String(body.objectId),
        objectType: String(body.objectType),
      });
      return json({ id: "item" });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { state, fetchImpl };
}

const config = { host: "http://langfuse.test", publicKey: "pk", secretKey: "sk" };

test("the review queue and its verdicts are created once, found by name after that", async () => {
  const { state, fetchImpl } = fakeLangfuse();
  await new LangfuseReviewQueues(config, fetchImpl).ensure("review");
  await new LangfuseReviewQueues(config, fetchImpl).ensure("review"); // a second process
  assert.deepEqual(
    state.queues.map((q) => q.name),
    ["Human review requests"],
  );
  assert.deepEqual(
    state.configs.map((c) => c.name),
    ["review_verdict"],
  );
  assert.deepEqual(state.configs[0]?.categories, [
    { label: "correct", value: 0 },
    { label: "wrong_figure", value: 1 },
    { label: "wrong_claim", value: 2 },
    { label: "unclear", value: 3 },
    { label: "advice_risk", value: 4 },
  ]);
  assert.deepEqual(state.queues[0]?.scoreConfigIds, ["cfg-1"]);
});

test("a turn goes into the queue under its Langfuse trace id (no dashes)", async () => {
  const { state, fetchImpl } = fakeLangfuse();
  await new LangfuseReviewQueues(config, fetchImpl).addTrace(
    "review",
    "29957652-d19e-41df-b492-b6e8b6d6e192",
  );
  assert.deepEqual(state.items, [
    { queueId: "q-1", objectId: "29957652d19e41dfb492b6e8b6d6e192", objectType: "TRACE" },
  ]);
});

function memoryStore(): JsonRecordStore<OutboxEntry> & { rows: OutboxEntry[] } {
  const store = {
    rows: [] as OutboxEntry[],
    list: async () => structuredClone(store.rows),
    save: async (rows: OutboxEntry[]) => {
      store.rows = structuredClone(rows);
    },
  };
  return store;
}

test("Langfuse down: the request is kept, the owner alerted, and delivered on the next flush", async () => {
  let up = false;
  const delivered: string[] = [];
  const queues: ReviewQueues = {
    addTrace: async (_kind, traceId) => {
      if (!up) throw new Error("Langfuse POST answered 503");
      delivered.push(traceId);
    },
    addScore: async () => {},
  };
  const alerts: object[] = [];
  const store = memoryStore();
  let n = 0;
  let clock = Date.parse("2026-11-05T10:00:00Z");
  const outbox = new ReviewOutbox({
    store,
    queues,
    log: { error: (obj) => alerts.push(obj) },
    newId: () => `id-${(n += 1)}`,
    now: () => new Date(clock),
  });
  assert.equal(await outbox.submit("review", "t-1"), "waiting");
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.attempts, 1);
  assert.match(
    String((alerts[0] as { errorClass?: string }).errorClass),
    /review_queue_unavailable/,
  );
  assert.equal(await outbox.submit("review", "t-1"), "waiting", "the same turn is not added twice");
  assert.equal(store.rows.length, 1);

  up = true;
  await outbox.flush();
  assert.deepEqual(delivered, [], "not before its next try is due (30 s after the failure)");
  clock += 30_000;
  await outbox.flush();
  assert.deepEqual(delivered, ["t-1"]);
  assert.equal(store.rows.length, 0, "delivered entries leave the outbox");
});

test("the customer's reference is short and readable", () => {
  assert.equal(challengeReference("aa5a528b-7fcb-4b6c-b1fd-e60315e798f7"), "AA5A528B");
});

test("a request Langfuse refuses is set aside, never sent again; a down Langfuse ends the flush early", async () => {
  const sent: string[] = [];
  let langfuseUp = true;
  const queues: ReviewQueues = {
    addTrace: async (_kind, traceId) => {
      sent.push(traceId);
      if (traceId === "t-bad") throw new HttpStatusError("Langfuse POST answered 400", 400);
      if (!langfuseUp) throw new HttpStatusError("Langfuse POST answered 503", 503);
    },
    addScore: async () => {},
  };
  const alerts: Array<{ errorClass?: string }> = [];
  const store = memoryStore();
  let n = 0;
  const clock = Date.parse("2026-11-05T10:00:00Z");
  const outbox = new ReviewOutbox({
    store,
    queues,
    log: { error: (obj) => alerts.push(obj) },
    newId: () => `id-${(n += 1)}`,
    now: () => new Date(clock),
  });
  assert.equal(await outbox.submit("review", "t-bad"), "waiting");
  assert.equal(alerts.at(-1)?.errorClass, "review_queue_rejected");
  await outbox.flush();
  assert.deepEqual(sent, ["t-bad"], "a refused request is not sent again");
  assert.deepEqual(await outbox.backlog(), { waiting: 0, oldest: null, rejected: 1 });

  langfuseUp = false;
  store.rows.push(
    { id: "a", kind: "review", traceId: "t-1", createdAt: "2026-11-05T09:00:00Z", attempts: 0 },
    { id: "b", kind: "review", traceId: "t-2", createdAt: "2026-11-05T09:00:00Z", attempts: 0 },
  );
  sent.length = 0;
  await outbox.flush();
  assert.deepEqual(sent, ["t-1"], "Langfuse down: t-2 waits for the next flush");
  assert.equal(store.rows.find((row) => row.id === "a")?.nextAttemptAt, "2026-11-05T10:00:30.000Z");

  assert.equal(outboxWaitMs(1), 30_000);
  assert.equal(outboxWaitMs(3), 120_000);
  assert.equal(outboxWaitMs(MAX_OUTBOX_ATTEMPTS), 3_600_000);
});
