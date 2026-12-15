/**
 * E11, doc 19 section 4, item 4: a turn whose trace cannot be written because
 * the database is down answers the "audit persistence unavailable" 503 with
 * Retry-After and the turn's trace id, on web chat, inbound and the public
 * API. Before, the database fault script's stop fault gave a generic 500 for
 * every turn, with the request id as its reference.
 *
 * The trace store here is the real PostgresTraceRepository over a pg pool
 * pointed at a closed port, so the error is the ECONNREFUSED that pg really
 * raises for a stopped database; a second store raises pg's own
 * DatabaseError with the codes PostgreSQL gives (57P01 when the server is
 * stopping, 23505 for a constraint violation). No database is needed.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { ApprovalService } from "../approval/service.js";
import { FileApprovalStore } from "../approval/store.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { PolicyAuditService } from "../policy-audit/service.js";
import { JsonlPolicyAuditStore } from "../policy-audit/store.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { PostgresTraceRepository } from "../trace/postgres-trace-repository.js";
import { TraceService } from "../trace/service.js";
import type { TraceRecord, TraceRepository } from "../trace/store.js";
import { registerChatRoutes } from "./chat.js";
import { registerInboundRoutes } from "./inbound.js";
import { registerPublicApiRoutes } from "./public-api.js";
import { AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS, TURN_TRACE_WAIT_LIMIT_MS } from "./turn-outcome.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

/** Fails fast: the 503 must come from the refused connection, not from item 15's wait limit. */
const FAIL_FAST_MS = TURN_TRACE_WAIT_LIMIT_MS / 2;

/** A port nothing listens on: taken from the system, then closed again. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** pg's DatabaseError with a PostgreSQL error code, as pg builds it from the server's reply. */
function postgresError(message: string, code: string): Error {
  return Object.assign(new pg.DatabaseError(message, 0, "error"), { code });
}

type Failure = "stopped" | "shutting down" | "constraint violation";

/**
 * A trace store that fails while `failure` is set and keeps traces in memory
 * once it is cleared (the database is back). "stopped" goes through the real
 * Postgres repository and a pool that cannot connect.
 */
async function switchableTraceStore() {
  const pool = new pg.Pool({ host: "127.0.0.1", port: await closedPort(), user: "nobody" });
  const postgres = new PostgresTraceRepository(pool);
  const kept = new Map<string, TraceRecord>();
  const state: { failure: Failure | null } = { failure: "stopped" };
  const repository: TraceRepository = {
    async insertOnce(record) {
      if (state.failure === "stopped") return postgres.insertOnce(record);
      if (state.failure === "shutting down")
        throw postgresError("terminating connection due to administrator command", "57P01");
      if (state.failure === "constraint violation")
        throw postgresError(
          'duplicate key value violates unique constraint "traces_pkey"',
          "23505",
        );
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
  return { repository, state, kept, close: () => pool.end() };
}

async function withChat(
  run: (
    app: FastifyInstance,
    dir: string,
    store: Awaited<ReturnType<typeof switchableTraceStore>>,
  ) => Promise<void>,
) {
  await withTempDir("eunomia-db-down-", async (dir) => {
    const store = await switchableTraceStore();
    const app = Fastify({ logger: false });
    registerChatRoutes(
      app,
      new ApprovalService(new FileApprovalStore(join(dir, "approvals.json"))),
      new TraceService(store.repository),
      new PolicyAuditService(new JsonlPolicyAuditStore(join(dir, "policy-audit.jsonl"))),
    );
    try {
      await run(app, dir, store);
    } finally {
      await app.close();
      await store.close();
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

/** The policy audit file, or "" when nothing has been appended yet. */
const auditLog = (dir: string) => readFile(join(dir, "policy-audit.jsonl"), "utf8").catch(() => "");

test("web chat: a stopped database (ECONNREFUSED) answers 503 with Retry-After and the turn's trace id", async () => {
  await withChat(async (app, dir, store) => {
    const startedAt = Date.now();
    const response = await chatTurn(app);
    const tookMs = Date.now() - startedAt;

    assert.equal(response.statusCode, 503, response.body);
    const body = response.json() as { error: string; traceId: string };
    assert.equal(body.error, "audit persistence unavailable");
    assert.equal(body.traceId, response.headers["x-trace-id"], "the turn's own trace id");
    assert.equal(response.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));
    assert.ok(tookMs < FAIL_FAST_MS, `answered after ${tookMs} ms`);
    // Fail closed: not served, so no audit record either.
    assert.doesNotMatch(await auditLog(dir), new RegExp(body.traceId));

    // Database back: the retry is served and recorded.
    store.state.failure = null;
    const retry = await chatTurn(app);
    assert.equal(retry.statusCode, 200, retry.body);
    assert.ok(store.kept.has(retry.headers["x-trace-id"] as string));
  });
});

test("web chat: the server stopping under the write (57P01) answers the same 503", async () => {
  await withChat(async (app, _dir, store) => {
    store.state.failure = "shutting down";
    const response = await chatTurn(app);
    assert.equal(response.statusCode, 503, response.body);
    assert.equal(response.json().error, "audit persistence unavailable");
    assert.equal(response.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));
  });
});

test("web chat: a constraint violation in the trace write is not 'unavailable': it stays a 500", async () => {
  await withChat(async (app, dir, store) => {
    store.state.failure = "constraint violation";
    const response = await chatTurn(app);
    assert.equal(response.statusCode, 500, response.body);
    assert.equal(response.headers["retry-after"], undefined);
    assert.equal(await auditLog(dir), "", "still not served: no audit record");
  });
});

const INBOUND_SECRET = "db-down-inbound-secret";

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
    payload: { customerId: fields.customerId, message: fields.message, externalMessageId },
  };
}

test("inbound: a stopped database answers 503 with Retry-After, and the retry is accepted", async () => {
  await withTempDir("eunomia-db-down-inbound-", async (dir) => {
    const store = await switchableTraceStore();
    const app = Fastify({ logger: false });
    registerInboundRoutes(
      app,
      {
        approvalService: new ApprovalService(new FileApprovalStore(join(dir, "approvals.json"))),
        traceService: new TraceService(store.repository),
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
      const first = await app.inject(message);
      assert.equal(first.statusCode, 503, first.body);
      assert.equal(first.json().error, "audit persistence unavailable");
      assert.equal(typeof first.json().traceId, "string");
      assert.equal(first.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));

      store.state.failure = null;
      const retry = await app.inject(message);
      assert.equal(retry.statusCode, 200, "the message id was forgotten, so the retry runs");
      const replayed = await app.inject(message);
      assert.equal(replayed.statusCode, 409, "a served message is still refused as a replay");
    } finally {
      await app.close();
      await store.close();
    }
  });
});

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

test("public API: a stopped database answers 503 with Retry-After and the trace id, and the retry is answered", async () => {
  await withTempDir("eunomia-db-down-public-", async (dir) => {
    const store = await switchableTraceStore();
    const keys = new MemoryPlatformKeyStore();
    const { key, secret } = newPlatformKey({
      partnerId: "test-partner",
      name: "db-down",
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
      traceService: new TraceService(store.repository),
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
      const first = await call("/conversations/c-1/messages", message);
      assert.equal(first.statusCode, 503, first.body);
      assert.equal(first.json().code, "unavailable");
      assert.equal(typeof first.json().details.trace_id, "string", "the turn's trace id");
      assert.equal(first.headers["retry-after"], String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS));

      store.state.failure = null;
      // The receipt is released without waiting; let that delete land before the retry.
      await new Promise((resolve) => setImmediate(resolve));
      const retry = await call("/conversations/c-1/messages", message);
      assert.equal(retry.statusCode, 200, retry.body);
    } finally {
      await app.close();
      await store.close();
    }
  });
});
