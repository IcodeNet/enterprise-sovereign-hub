/**
 * E11, doc 19 section 4, item 15: a turn waits a bounded time for its trace
 * write. Before, the 20-second turn deadline ended before the trace write,
 * which then waited in the write queue with no limit: with a frozen database
 * 55 of 160 turns got no reply within the web app's 25 seconds.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { ApprovalService } from "../approval/service.js";
import { FileApprovalStore } from "../approval/store.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { PolicyAuditService } from "../policy-audit/service.js";
import { JsonlPolicyAuditStore } from "../policy-audit/store.js";
import { GRACEFUL_STOP_LIMIT_MS } from "../shared/graceful-stop.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { TraceService } from "../trace/service.js";
import type { TraceRecord, TraceRepository } from "../trace/store.js";
import { registerChatRoutes } from "./chat.js";
import { registerInboundRoutes } from "./inbound.js";
import { registerPublicApiRoutes } from "./public-api.js";
import { DEFAULT_TURN_DEADLINE_MS } from "./chat-turn.js";
import {
  AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS,
  persistTurnOutcomeWithPolicy,
  requestArrivedAt,
  TURN_TRACE_WAIT_LIMIT_MS,
  TURN_TRACE_WRITTEN_BY_MS,
  traceWaitLimitMs,
} from "./turn-outcome.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

/**
 * The web app's chat limit, read from its source (DEFAULT_UPSTREAM_TIMEOUT_MS
 * in apps/web/app/api/chat/route.ts): the API cannot import a Next.js route.
 */
const WEB_CHAT_LIMIT_MS = (() => {
  const source = readFileSync(
    new URL("../../../web/app/api/chat/route.ts", import.meta.url),
    "utf8",
  );
  const match = /const DEFAULT_UPSTREAM_TIMEOUT_MS = ([\d_]+);/.exec(source);
  assert.ok(match, "the web app names its chat limit DEFAULT_UPSTREAM_TIMEOUT_MS");
  return Number(match[1]!.replaceAll("_", ""));
})();
/** How late past the limit the reply may come on a busy test machine. */
const REPLY_SLACK_MS = 1_500;
/** Past this the test fails instead of hanging, which is what a wait with no limit does. */
const TEST_TIMEOUT_MS = TURN_TRACE_WAIT_LIMIT_MS + 10_000;

/** A trace repository that hangs on every write, like a frozen database, until released. */
function frozenTraceRepository() {
  const kept = new Map<string, TraceRecord>();
  const calls: string[] = [];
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
      calls.push(`insert ${record.traceId}`);
      if (frozen) await released;
      const existing = kept.get(record.traceId);
      if (existing) return { record: existing, inserted: false };
      kept.set(record.traceId, record);
      return { record, inserted: true };
    },
    async get(traceId) {
      calls.push(`get ${traceId}`);
      return kept.get(traceId) ?? null;
    },
    async modelLatencies() {
      return [];
    },
  };
  return { repository, kept, calls, release };
}

test("the trace wait fits after the turn deadline, inside the graceful stop and web limits", () => {
  assert.ok(WEB_CHAT_LIMIT_MS > 0);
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
    const { repository, calls, release } = frozenTraceRepository();
    const startedAt = Date.now();
    const persisted = await persistTurnOutcomeWithPolicy({
      app: { log: { error: () => undefined } } as never,
      traceService: new TraceService(repository),
      policyAuditService: { record: async () => undefined } as never,
      strictAuditOutcomes: new Set(),
      turn: {
        traceId: "turn-late",
        customerId: "customer-001",
        startedAt,
      },
      requestArrivedAt: startedAt - TURN_TRACE_WRITTEN_BY_MS,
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
    // Never queued: no trace saying "served" can be saved after the 503.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, []);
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
      requestArrivedAt: startedAt,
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

test("requestArrivedAt reads Fastify's clock, which starts when the request is received", () => {
  assert.equal(requestArrivedAt({ elapsedTime: 2_500 } as never, 10_000), 7_500);
});

const INBOUND_SECRET = "trace-wait-inbound-secret";

/** A signed inbound message, the same way the channel gateway signs one (routes/inbound.ts). */
function signedInbound(externalMessageId: string, timestampSeconds: number) {
  const fields = {
    channel: "telegram",
    channelId: "telegram-bot-1",
    customerId: "customer-001",
    message: "what is my balance?",
    externalMessageId,
    timestamp: String(timestampSeconds),
  };
  const payload = Object.entries(fields)
    .map(([name, value]) => `${name}:${Buffer.byteLength(value, "utf8")}:${value}`)
    .join("|");
  return {
    method: "POST" as const,
    url: "/v1/inbound/telegram",
    headers: {
      "channel-id": fields.channelId,
      "channel-signature": createHmac("sha256", INBOUND_SECRET).update(payload).digest("hex"),
      "channel-timestamp": fields.timestamp,
      "content-type": "application/json",
    },
    payload: {
      customerId: fields.customerId,
      message: fields.message,
      externalMessageId,
    },
  };
}

test(
  "inbound: the 503 carries Retry-After, and the retry it invites is accepted, not a duplicate",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withTempDir("eunomia-trace-wait-inbound-", async (dir) => {
      const { repository, release } = frozenTraceRepository();
      const app = Fastify({ logger: false });
      registerInboundRoutes(
        app,
        {
          approvalService: new ApprovalService(new FileApprovalStore(join(dir, "approvals.json"))),
          traceService: new TraceService(repository),
          policyAuditService: new PolicyAuditService(
            new JsonlPolicyAuditStore(join(dir, "policy-audit.jsonl")),
          ),
          strictAuditOutcomes: new Set(),
        },
        {
          channelSecret: INBOUND_SECRET,
          channelCustomersJson: '{"telegram-bot-1":["customer-001"]}',
          maxSignatureAgeSeconds: 300,
        },
      );
      try {
        const message = signedInbound(randomUUID(), Math.floor(Date.now() / 1000));
        const startedAt = Date.now();
        const first = await app.inject(message);
        const tookMs = Date.now() - startedAt;
        assert.equal(first.statusCode, 503);
        assert.equal(first.json().error, "audit persistence unavailable");
        assert.equal(first.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));
        assert.ok(
          tookMs < TURN_TRACE_WAIT_LIMIT_MS + REPLY_SLACK_MS,
          `answered after ${tookMs} ms`,
        );

        release();
        const retry = await app.inject(message);
        assert.equal(retry.statusCode, 200, retry.body);
        const replayed = await app.inject(message);
        assert.equal(replayed.statusCode, 409, "a served message is still refused as a replay");
      } finally {
        release();
        await app.close();
      }
    });
  },
);

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

test(
  "public API: the 503 carries Retry-After, and the retry of the same message id is answered",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withTempDir("eunomia-trace-wait-public-", async (dir) => {
      const { repository, release } = frozenTraceRepository();
      const keys = new MemoryPlatformKeyStore();
      const { key, secret } = newPlatformKey({
        partnerId: "test-partner",
        name: "trace-wait",
        scope: "runtime",
        now: new Date().toISOString(),
      });
      await keys.insert(key);
      const app = Fastify({ logger: false });
      registerPublicApiRoutes(app, {
        keys,
        publicConversations: new MemoryPublicConversationStore(),
        customerGrants: new MemoryCustomerGrantStore({ "test-partner": ["customer-001"] }),
        conversations: memoryConversations(),
        approvalService: new ApprovalService(new FileApprovalStore(join(dir, "approvals.json"))),
        traceService: new TraceService(repository),
        policyAuditService: new PolicyAuditService(
          new JsonlPolicyAuditStore(join(dir, "policy-audit.jsonl")),
        ),
        strictAuditOutcomes: new Set(),
      });
      const call = (url: string, payload: object) =>
        app.inject({
          method: "POST",
          url: `/public/v1${url}`,
          headers: { authorization: `Bearer ${secret}` },
          payload,
        });
      try {
        const started = await call("/conversations", {
          id: "c-1",
          customer_id: "customer-001",
          channel: "web",
        });
        assert.equal(started.statusCode, 201, started.body);
        const message = { id: "m-1", body: "what is my balance?" };
        const startedAt = Date.now();
        const first = await call("/conversations/c-1/messages", message);
        const tookMs = Date.now() - startedAt;
        assert.equal(first.statusCode, 503, first.body);
        assert.equal(first.json().code, "unavailable");
        assert.equal(first.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));
        assert.ok(
          tookMs < TURN_TRACE_WAIT_LIMIT_MS + REPLY_SLACK_MS,
          `answered after ${tookMs} ms`,
        );

        release();
        const retry = await call("/conversations/c-1/messages", message);
        assert.equal(retry.statusCode, 200, retry.body);
      } finally {
        release();
        await app.close();
      }
    });
  },
);
