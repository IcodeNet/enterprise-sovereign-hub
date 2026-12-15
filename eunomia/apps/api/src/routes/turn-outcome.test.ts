/**
 * E11, doc 19 section 4, item 15: a turn waits a bounded time for its trace
 * write. Before, the 20-second turn deadline ended before the trace write,
 * which then waited in the write queue with no limit: with a frozen database
 * 55 of 160 turns got no reply within the web app's 25 seconds.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { ApprovalService } from "../approval/service.js";
import { FileApprovalStore } from "../approval/store.js";
import { PolicyAuditService } from "../policy-audit/service.js";
import { JsonlPolicyAuditStore } from "../policy-audit/store.js";
import { GRACEFUL_STOP_LIMIT_MS } from "../shared/graceful-stop.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { TraceService } from "../trace/service.js";
import type { TraceRecord, TraceRepository } from "../trace/store.js";
import { registerChatRoutes } from "./chat.js";
import { DEFAULT_TURN_DEADLINE_MS } from "./chat-turn.js";
import {
  AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS,
  persistTurnOutcomeWithPolicy,
  TURN_TRACE_WAIT_LIMIT_MS,
  TURN_TRACE_WRITTEN_BY_MS,
  traceWaitLimitMs,
} from "./turn-outcome.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

/** The web app's chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS in apps/web/app/api/chat/route.ts). */
const WEB_CHAT_LIMIT_MS = 25_000;
/** How late past the limit the reply may come on a busy test machine. */
const REPLY_SLACK_MS = 1_500;
/** Past this the test fails instead of hanging, which is what a wait with no limit does. */
const TEST_TIMEOUT_MS = TURN_TRACE_WAIT_LIMIT_MS + 10_000;

/** A trace repository that hangs on every write, like a frozen database, until released. */
function frozenTraceRepository() {
  const kept = new Map<string, TraceRecord>();
  let frozen = true;
  let resolveRelease!: () => void;
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const release = () => {
    frozen = false;
    resolveRelease();
  };
  const repository: TraceRepository = {
    async insertOnce(record) {
      if (frozen) await released;
      const existing = kept.get(record.traceId);
      if (existing) return { record: existing, inserted: false };
      kept.set(record.traceId, record);
      return { record, inserted: true };
    },
    async get(traceId) {
      return kept.get(traceId) ?? null;
    },
    async modelLatencies() {
      return [];
    },
  };
  return { repository, kept, release };
}

test("the trace wait fits after the turn deadline, inside the graceful stop and web limits", () => {
  assert.equal(TURN_TRACE_WRITTEN_BY_MS, DEFAULT_TURN_DEADLINE_MS + TURN_TRACE_WAIT_LIMIT_MS);
  assert.ok(TURN_TRACE_WRITTEN_BY_MS < GRACEFUL_STOP_LIMIT_MS, "a stop does not cut a reply off");
  assert.ok(TURN_TRACE_WRITTEN_BY_MS < WEB_CHAT_LIMIT_MS, "the web app gets the API's own reply");
});

test("the trace wait shrinks when reads before the deadline used up time, and never goes below zero", () => {
  const now = 1_000_000;
  assert.equal(
    traceWaitLimitMs(now, now),
    TURN_TRACE_WAIT_LIMIT_MS,
    "a fresh turn gets the full wait",
  );
  const lateStart = now - (TURN_TRACE_WRITTEN_BY_MS - 1_000);
  assert.equal(traceWaitLimitMs(lateStart, now), 1_000, "only the time left before 23 s");
  assert.equal(traceWaitLimitMs(now - TURN_TRACE_WRITTEN_BY_MS - 5_000, now), 0);
});

test(
  "a turn already past the point its trace was due fails closed at once",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    const { repository, release } = frozenTraceRepository();
    const startedAt = Date.now();
    const persisted = await persistTurnOutcomeWithPolicy({
      app: { log: { error: () => undefined } } as never,
      traceService: new TraceService(repository),
      policyAuditService: { record: async () => undefined } as never,
      strictAuditOutcomes: new Set(),
      turn: {
        traceId: "turn-late",
        customerId: "customer-001",
        startedAt: startedAt - TURN_TRACE_WRITTEN_BY_MS,
      },
      outcome: "turn_failed",
      intent: "balance",
      model: null,
      toolName: null,
      policy: { decision: "allow" } as never,
    });
    const waitedMs = Date.now() - startedAt;
    release();
    assert.equal(persisted, false);
    assert.ok(waitedMs < REPLY_SLACK_MS, `waited ${waitedMs} ms`);
  },
);

test(
  "a trace write that cannot finish in time fails the turn closed without an audit append",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    const { repository, release } = frozenTraceRepository();
    let auditAppends = 0;
    const errors: string[] = [];
    const startedAt = Date.now();
    const persisted = await persistTurnOutcomeWithPolicy({
      app: { log: { error: (_obj: object, msg: string) => errors.push(msg) } } as never,
      traceService: new TraceService(repository),
      policyAuditService: {
        record: async () => {
          auditAppends += 1;
        },
      } as never,
      strictAuditOutcomes: new Set(),
      turn: { traceId: "turn-frozen", customerId: "customer-001", startedAt },
      outcome: "reply_served",
      intent: "balance",
      model: null,
      toolName: null,
      policy: {
        decision: "allow",
        riskTier: "low",
        actionClass: "read",
        requiresReviewerApproval: false,
      } as never,
    });
    const waitedMs = Date.now() - startedAt;
    release();

    assert.equal(persisted, false, "not served: the caller answers audit persistence unavailable");
    assert.equal(auditAppends, 0, "no audit record for a turn that was not served");
    assert.deepEqual(errors, ["trace write waited too long; turn not served"]);
    assert.ok(waitedMs >= TURN_TRACE_WAIT_LIMIT_MS - 1, `waited ${waitedMs} ms`);
    assert.ok(waitedMs < TURN_TRACE_WAIT_LIMIT_MS + REPLY_SLACK_MS, `waited ${waitedMs} ms`);
  },
);

async function withFrozenTraceChat(
  run: (app: FastifyInstance, dir: string, release: () => void) => Promise<void>,
) {
  await withTempDir("eunomia-trace-wait-", async (dir) => {
    const { repository, release } = frozenTraceRepository();
    const app = Fastify({ logger: false });
    registerChatRoutes(
      app,
      new ApprovalService(new FileApprovalStore(join(dir, "approvals.json"))),
      new TraceService(repository),
      new PolicyAuditService(new JsonlPolicyAuditStore(join(dir, "policy-audit.jsonl"))),
    );
    try {
      await run(app, dir, release);
    } finally {
      release();
      await app.close();
    }
  });
}

const chatTurn = (app: FastifyInstance) =>
  app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: "Bearer demo-customer-001" },
    payload: { message: "what is my balance?" },
  });

test(
  "web chat: with the trace store frozen the turn answers 503 with Retry-After within the limit",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withFrozenTraceChat(async (app, dir, release) => {
      const startedAt = Date.now();
      const response = await chatTurn(app);
      const tookMs = Date.now() - startedAt;

      assert.equal(response.statusCode, 503);
      const body = response.json() as { error: string; traceId: string };
      assert.equal(body.error, "audit persistence unavailable");
      assert.equal(body.traceId, response.headers["x-trace-id"]);
      assert.equal(response.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));
      assert.ok(tookMs >= TURN_TRACE_WAIT_LIMIT_MS - 1, `answered after ${tookMs} ms`);
      assert.ok(tookMs < TURN_TRACE_WAIT_LIMIT_MS + REPLY_SLACK_MS, `answered after ${tookMs} ms`);

      // Once the database is back, the queue is not stuck: the next turn is served.
      release();
      const next = await chatTurn(app);
      assert.equal(next.statusCode, 200);
      const audit = await readFile(join(dir, "policy-audit.jsonl"), "utf8");
      assert.doesNotMatch(audit, new RegExp(body.traceId), "the unserved turn has no audit row");
      assert.match(audit, new RegExp(next.headers["x-trace-id"] as string));
    });
  },
);
