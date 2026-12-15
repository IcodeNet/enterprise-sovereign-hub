import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Conversation } from "../conversation/store.js";
import { buildApp } from "../server.js";
import { FileJsonRecordStore } from "./file-json-record-store.js";
import {
  idempotencyHooks,
  type Claim,
  type IdempotentReplyStore,
  isRetryableStatus,
  keptReply,
  MAX_KEPT_REPLY_BYTES,
  MemoryIdempotentReplies,
  REPLAYED_HEADER,
  RUN_AFTER_WAIT_START_BY_MS,
  WAIT_BUDGET_MS,
  WEB_CHAT_LIMIT_MS,
} from "./idempotent-replies.js";
import { TURN_TRACE_WRITTEN_BY_MS } from "../routes/chat-turn.js";
import { withTempDir } from "./test-temp-dir.js";

const ok = { status: 200, headers: { "content-type": "application/json" }, payload: "{}" };

async function claimOf(replies: MemoryIdempotentReplies, key: string, fingerprint = "f") {
  const begun = await replies.begin("c", key, fingerprint);
  assert.equal(begun.kind, "run");
  if (begun.kind !== "run") throw new Error("not claimed");
  return begun.claim;
}

test("a final reply is replayed; a 'try again' reply frees the key so the retry runs", async () => {
  const replies = new MemoryIdempotentReplies();
  const claim = await claimOf(replies, "k1");
  assert.equal((await replies.begin("c", "k1", "f")).kind, "wait");
  await replies.finish(claim, ok);
  assert.deepEqual(await replies.begin("c", "k1", "f"), { kind: "replay", reply: ok });
  assert.equal((await replies.begin("c", "k1", "other body")).kind, "conflict");
  // Keys are per customer: the same key for another customer is a new run.
  assert.equal((await replies.begin("another", "k1", "f")).kind, "run");

  for (const status of [408, 425, 429, 500, 502, 503]) {
    const held = await claimOf(replies, `s${status}`);
    await replies.finish(held, { ...ok, status });
    assert.equal((await replies.begin("c", `s${status}`, "f")).kind, "run", `${status} is retried`);
  }
  for (const status of [200, 400, 401, 404, 409]) assert.equal(isRetryableStatus(status), false);
});

test("a reply too large to keep is replayed as a 409 'already handled', never run again", async () => {
  const replies = new MemoryIdempotentReplies();
  const claim = await claimOf(replies, "big");
  const payload = "x".repeat(MAX_KEPT_REPLY_BYTES + 1);
  await replies.finish(claim, { ...ok, headers: { ...ok.headers, "x-trace-id": "t-1" }, payload });
  const again = await replies.begin("c", "big", "f");
  assert.equal(again.kind, "replay");
  if (again.kind !== "replay") return;
  assert.equal(again.reply.status, 409);
  assert.equal(again.reply.headers["x-trace-id"], "t-1");
  assert.match(JSON.parse(again.reply.payload).error, /already handled/);
  // A reply at the limit is kept word for word.
  const exact = { ...ok, payload: "y".repeat(MAX_KEPT_REPLY_BYTES) };
  assert.deepEqual(keptReply(exact), exact);
});

test("kept replies expire, a client that went away frees its key, and the store stays bounded", async () => {
  let now = 0;
  const replies = new MemoryIdempotentReplies({ ttlMs: 1_000, maxEntries: 2, now: () => now });
  await replies.finish(await claimOf(replies, "a"), ok);
  now = 999;
  assert.equal((await replies.begin("c", "a", "f")).kind, "replay", "kept until the time runs out");
  now = 2_000;
  const claim = await claimOf(replies, "a");

  const waiting = await replies.begin("c", "a", "f");
  assert.equal(waiting.kind, "wait");
  await replies.abandon(claim);
  if (waiting.kind === "wait") await waiting.settled;
  await replies.finish(await claimOf(replies, "a"), ok);

  for (const key of ["b", "c", "d"]) {
    await replies.finish(await claimOf(replies, key), ok);
  }
  await replies.begin("c", "e", "f");
  assert.ok(replies.size() <= 3, `bounded, got ${replies.size()}`);
});

test("end to end: a turn sent twice with one key runs once, even when both arrive together", async () => {
  await withTempDir("eunomia-idempotency-", async (dir) => {
    let composed = 0;
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      conversationStorePath: join(dir, "conversations.json"),
      // The store in this process's memory; the PostgreSQL one has its own tests.
      idempotentReplies: new MemoryIdempotentReplies(),
      onlineComposer: async () => {
        composed += 1;
        return "You hold £157,500.00 in total.";
      },
    });
    const conversationId = "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c22";
    const send = (token: string, key: string, message = "What is my balance?") =>
      app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
        payload: { message, mode: "online", model: "gpt-4o-mini", conversationId },
      });
    try {
      const both = await Promise.all([
        send("demo-customer-001", "turn-key-0001"),
        send("demo-customer-001", "turn-key-0001"),
      ]);
      // Either request may reach the server first: the one that ran is the one
      // without the replay header, whichever order they were sent in.
      const ranFirst = both.findIndex((reply) => reply.headers[REPLAYED_HEADER] === undefined);
      assert.notEqual(ranFirst, -1, "one of the two ran the turn");
      const first = both[ranFirst]!;
      const second = both[1 - ranFirst]!;
      const third = await send("demo-customer-001", "turn-key-0001");
      assert.equal(composed, 1, "the model was asked once");
      for (const repeat of [second, third]) {
        assert.equal(repeat.statusCode, 200);
        assert.equal(repeat.headers[REPLAYED_HEADER], "true");
        assert.equal(repeat.json().traceId, first.json().traceId);
        assert.equal(repeat.headers["x-trace-id"], first.headers["x-trace-id"]);
      }
      assert.equal(first.headers[REPLAYED_HEADER], undefined);
      const stored = await new FileJsonRecordStore<Conversation>(
        join(dir, "conversations.json"),
      ).list();
      assert.equal(stored[0]?.turns.length, 1, "the conversation has the turn once");

      const reused = await send("demo-customer-001", "turn-key-0001", "Am I covered?");
      assert.equal(reused.statusCode, 422);
      // Keys are per customer: another customer's identical key is their own turn.
      const other = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-002", "idempotency-key": "turn-key-0001" },
        payload: { message: "What is my balance?" },
      });
      assert.equal(other.statusCode, 200);
      assert.equal(other.headers[REPLAYED_HEADER], undefined);

      assert.equal((await send("demo-customer-001", "bad key!")).statusCode, 400);
      // No key: runs as before.
      const plain = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "What is my balance?" },
      });
      assert.equal(plain.statusCode, 200);
    } finally {
      await app.close();
    }
  });
});

test("end to end: a turn refused by the rate limit is not kept, so its retry runs", async () => {
  await withTempDir("eunomia-idempotency-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      rateLimit: { maxPerWindow: 1, windowMs: 60_000 },
      idempotentReplies: new MemoryIdempotentReplies(),
    });
    const send = (key: string) =>
      app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001", "idempotency-key": key },
        payload: { message: "What is my balance?" },
      });
    try {
      assert.equal((await send("turn-key-a001")).statusCode, 200);
      const limited = await send("turn-key-b001");
      assert.equal(limited.statusCode, 429);
      assert.ok(limited.headers["retry-after"]);
      const again = await send("turn-key-b001");
      assert.equal(again.statusCode, 429, "ran again (and was limited again), not replayed");
      assert.equal(again.headers[REPLAYED_HEADER], undefined);
    } finally {
      await app.close();
    }
  });
});

/**
 * The web app's chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS in
 * apps/web/app/api/chat/route.ts), written out here so the check does not
 * lean on the constant under test.
 */
const WEB_APP_GIVES_UP_AFTER_MS = 25_000;

/** Runs the hook's preHandler for one keyed request on fake timers; returns when it answered and what. */
async function timedRetry(t: TestContext, replies: IdempotentReplyStore) {
  const sent: { status?: number; headers: Record<string, string>; body?: unknown } = {
    headers: {},
  };
  const reply = {
    // Fastify's time since the request arrived: it arrived as the hook began.
    elapsedTime: 0,
    status(code: number) {
      sent.status = code;
      return this;
    },
    header(name: string, value: string) {
      sent.headers[name] = value;
      return this;
    },
    headers(values: Record<string, string>) {
      Object.assign(sent.headers, values);
      return this;
    },
    send(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  const request = {
    headers: { "idempotency-key": "turn-busy-0001" },
    user: { customerId: "c" },
    body: { message: "What is my balance?" },
    log: { error: () => {} },
  };
  const state = { answered: false };
  void idempotencyHooks(replies)
    .preHandler(request as unknown as FastifyRequest, reply as unknown as FastifyReply)
    .then(() => {
      state.answered = true;
    });
  // Moves the fake clock on 100 ms at a time, up to 100 s, until the hook answers.
  let elapsedMs = 0;
  while (!state.answered && elapsedMs < 100_000) {
    t.mock.timers.tick(100);
    elapsedMs += 100;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { answered: state.answered, elapsedMs, sent };
}

test("a retry of a run still going on another copy waits within the web app's limit, then gets 409 with Retry-After", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const waitsOffered: number[] = [];
  // Another copy's run that never ends: each look settles only after 25 s, as one remote wait did before.
  const busyElsewhere: IdempotentReplyStore = {
    begin: async (_customer, _key, _fingerprint, waitMs) => {
      waitsOffered.push(waitMs ?? Number.NaN);
      return { kind: "wait", settled: new Promise((resolve) => setTimeout(resolve, 25_000)) };
    },
    finish: async () => {},
    abandon: async () => {},
  };
  const { answered, elapsedMs, sent } = await timedRetry(t, busyElsewhere);
  assert.ok(answered, "the hook answered");
  assert.ok(
    elapsedMs < WEB_APP_GIVES_UP_AFTER_MS,
    `answered after ${elapsedMs} ms, before the web app gives up at ${WEB_APP_GIVES_UP_AFTER_MS} ms`,
  );
  assert.ok(elapsedMs >= WAIT_BUDGET_MS, "and only once the wait budget was used");
  assert.equal(sent.status, 409);
  assert.equal(sent.headers["retry-after"], "1");
  const body = sent.body as { error: string; retryable: boolean };
  assert.equal(body.error, "This request is still being answered");
  assert.equal(body.retryable, true);
  // The store is told how much of the budget is left, so its own polling stops in time too.
  assert.equal(waitsOffered[0], WAIT_BUDGET_MS);
  assert.ok(waitsOffered.every((ms) => ms <= WAIT_BUDGET_MS));
});

test("a retry of a run in this process that never ends also gives up within the web app's limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const replies = new MemoryIdempotentReplies();
  // The first run holds the key and never finishes.
  const first = await replies.begin("c", "turn-busy-0001", "unused");
  assert.equal(first.kind, "run");
  const { answered, elapsedMs, sent } = await timedRetry(
    t,
    // The retry's fingerprint must match the first run's, so it waits rather than conflicts.
    {
      begin: (customer, key) => replies.begin(customer, key, "unused"),
      finish: async () => {},
      abandon: async () => {},
    },
  );
  assert.ok(answered, "the hook answered instead of waiting for ever");
  assert.ok(elapsedMs < WEB_APP_GIVES_UP_AFTER_MS, `answered after ${elapsedMs} ms`);
  assert.equal(sent.status, 409);
  assert.equal(sent.headers["retry-after"], "1");
});

/**
 * A store where the first run is still going on another copy and ends with
 * "try again" after `endsAfterMs`, freeing the key: the retry's next look
 * claims it. Records each claim the retry frees without running.
 */
function firstRunEndsWithTryAgain(endsAfterMs: number) {
  const freed: Claim[] = [];
  let looks = 0;
  const store: IdempotentReplyStore = {
    begin: async (customerId, key) => {
      looks += 1;
      if (looks === 1) {
        return {
          kind: "wait",
          settled: new Promise((resolve) => setTimeout(resolve, endsAfterMs)),
        };
      }
      return { kind: "run", claim: { customerId, key, token: "retry-claim" } };
    },
    finish: async () => {},
    abandon: async (claim) => {
      freed.push(claim);
    },
  };
  return { store, freed };
}

test("a whole turn started after a wait still fits in the web app's limit", () => {
  assert.equal(RUN_AFTER_WAIT_START_BY_MS, WEB_CHAT_LIMIT_MS - TURN_TRACE_WRITTEN_BY_MS);
  assert.equal(RUN_AFTER_WAIT_START_BY_MS, 2_000);
});

test("a retry whose wait ends too late for a whole turn frees the key unrun and gets 409 with Retry-After", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  // The first run answers 503 after 5 s: a turn started then could end 28 s after the retry arrived.
  const { store, freed } = firstRunEndsWithTryAgain(5_000);
  const { answered, elapsedMs, sent } = await timedRetry(t, store);
  assert.ok(answered, "the hook answered");
  assert.ok(elapsedMs < WEB_APP_GIVES_UP_AFTER_MS, `answered after ${elapsedMs} ms`);
  assert.equal(sent.status, 409, "the retry did not run the turn");
  assert.equal(sent.headers["retry-after"], "1");
  assert.equal((sent.body as { error: string }).error, "This request is still being answered");
  assert.deepEqual(
    freed.map((claim) => claim.token),
    ["retry-claim"],
    "the key it claimed is freed, so the client's next retry runs the turn",
  );
});

test("a retry whose wait ends in time for a whole turn runs it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const { store, freed } = firstRunEndsWithTryAgain(1_000);
  const { answered, sent } = await timedRetry(t, store);
  assert.ok(answered, "the hook let the turn through");
  assert.equal(sent.status, undefined, "no reply from the hook: the route runs the turn");
  assert.deepEqual(freed, []);
});
