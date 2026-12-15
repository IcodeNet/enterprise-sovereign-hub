/**
 * E11, doc 19 section 4, item 8: the overall in-flight limit on the turn
 * routes. With the process full, web chat, inbound and the public API refuse
 * a new turn at once with 503 and Retry-After (back-pressure); the slot of
 * every turn comes back however the turn ends; and a refused inbound message
 * or public API message can be sent again and is answered.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { ApprovalService } from "../approval/service.js";
import { FileApprovalStore } from "../approval/store.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { PolicyAuditService } from "../policy-audit/service.js";
import { JsonlPolicyAuditStore } from "../policy-audit/store.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  OVERLOADED_RETRY_AFTER_SECONDS,
  registerOverloadGate,
  TurnSlots,
} from "../shared/turn-slots.js";
import { TraceService } from "../trace/service.js";
import type { TraceRecord, TraceRepository } from "../trace/store.js";
import type { TurnTelemetry } from "../trace/turn-telemetry.js";
import { registerChatRoutes } from "./chat.js";
import { registerInboundRoutes } from "./inbound.js";
import { registerPublicApiRoutes } from "./public-api.js";
import { TURN_TRACE_WAIT_LIMIT_MS } from "./turn-outcome.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

/**
 * A refusal must not wait for anything: no turn, no store. Well under the
 * 100 ms or so a loaded turn takes (doc 21), with room for a busy test machine.
 */
const FAST_REFUSAL_MS = 250;
const TEST_TIMEOUT_MS = TURN_TRACE_WAIT_LIMIT_MS + 10_000;
const INBOUND_SECRET = "turn-slots-inbound-secret";
/** Test-only header: see the preValidation hook in withDoors. */
const FILL_BEFORE_HANDLER = "x-test-fill-before-handler";

/**
 * The two places a turn can be refused: the route's early check (the process
 * was already full when the request arrived) and the handler's own slot
 * check (it filled up while the request was being read).
 */
const REFUSAL_POINTS = [
  { name: "by the early check", fill: (slots: TurnSlots) => slots.tryAcquire(), headers: {} },
  {
    name: "by the handler",
    fill: () => null,
    headers: { [FILL_BEFORE_HANDLER]: "1" },
  },
] as const;

/** A trace store that hangs on every write until released, so a turn stays in flight. */
function holdingTraceRepository() {
  const kept = new Map<string, TraceRecord>();
  let held = true;
  let resolveRelease!: () => void;
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const repository: TraceRepository = {
    async insertOnce(record) {
      if (held) await released;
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
  return {
    repository,
    release: () => {
      held = false;
      resolveRelease();
    },
  };
}

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

/** Telemetry that throws when a turn starts: the handler itself fails (an unexpected error). */
const throwingTelemetry = {
  inTurn: async () => {
    throw new Error("telemetry exploded");
  },
} as unknown as TurnTelemetry;

interface Doors {
  app: FastifyInstance;
  slots: TurnSlots;
  release: () => void;
  chat: (headers?: Record<string, string>) => Promise<LightMyRequestResponse>;
  inbound: (
    externalMessageId: string,
    headers?: Record<string, string>,
  ) => Promise<LightMyRequestResponse>;
  publicMessage: (
    messageId: string,
    headers?: Record<string, string>,
  ) => Promise<LightMyRequestResponse>;
  /** Gives back the slots taken by requests sent with FILL_BEFORE_HANDLER. */
  releaseFillers: () => void;
}

/** Web chat, inbound and the public API in one app, sharing one count, as server.ts wires them. */
async function withDoors(
  options: {
    max?: number;
    holdTraces?: boolean;
    turnTelemetry?: TurnTelemetry;
    turnDeadlineMs?: number;
    hangClassifier?: boolean;
  },
  run: (doors: Doors) => Promise<void>,
) {
  await withTempDir("eunomia-turn-slots-", async (dir) => {
    const slots = new TurnSlots(options.max ?? 1);
    const held = holdingTraceRepository();
    if (!options.holdTraces) held.release();
    const traceService = new TraceService(held.repository);
    const approvalService = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")));
    const policyAuditService = new PolicyAuditService(
      new JsonlPolicyAuditStore(join(dir, "policy-audit.jsonl")),
    );
    const turnDepsOverride = options.hangClassifier
      ? { classifyIntent: () => new Promise<never>(() => {}) }
      : undefined;
    const shared = {
      turnSlots: slots,
      ...(options.turnTelemetry ? { turnTelemetry: options.turnTelemetry } : {}),
      ...(options.turnDeadlineMs ? { turnDeadlineMs: options.turnDeadlineMs } : {}),
      ...(turnDepsOverride ? { turnDepsOverride } : {}),
    };
    const app = Fastify({ logger: false });
    // As server.ts does: the overload gate before any other work.
    registerOverloadGate(app, slots);
    /**
     * A request sent with FILL_BEFORE_HANDLER takes the last slot after the
     * route's early check let it through and before its handler runs, as a
     * turn arriving in between would: the handler's own check must refuse it.
     */
    const fillers: Array<{ release(): void }> = [];
    app.addHook("preValidation", async (request) => {
      if (request.headers[FILL_BEFORE_HANDLER] === undefined) return;
      const filler = slots.tryAcquire();
      if (filler) fillers.push(filler);
    });
    registerChatRoutes(app, approvalService, traceService, policyAuditService, shared);
    const doorDeps = {
      approvalService,
      traceService,
      policyAuditService,
      strictAuditOutcomes: new Set<never>(),
      ...shared,
    };
    registerInboundRoutes(app, doorDeps, {
      channelSecret: INBOUND_SECRET,
      channelCustomersJson: '{"telegram-bot-1":["customer-001"]}',
      maxSignatureAgeSeconds: 300,
    });
    const keys = new MemoryPlatformKeyStore();
    const { key, secret } = newPlatformKey({
      partnerId: "test-partner",
      name: "turn-slots",
      scope: "runtime",
      now: new Date().toISOString(),
    });
    await keys.insert(key);
    registerPublicApiRoutes(app, {
      ...doorDeps,
      keys,
      publicConversations: new MemoryPublicConversationStore(),
      customerGrants: new MemoryCustomerGrantStore({ "test-partner": ["customer-001"] }),
      conversations: memoryConversations(),
    });
    const publicCall = (url: string, payload: object, headers: Record<string, string> = {}) =>
      app.inject({
        method: "POST",
        url: `/public/v1${url}`,
        headers: { authorization: `Bearer ${secret}`, ...headers },
        payload,
      });
    const started = await publicCall("/conversations", {
      id: "c-1",
      customer_id: "customer-001",
      channel: "web",
    });
    assert.equal(started.statusCode, 201, started.body);
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      await run({
        app,
        slots,
        release: held.release,
        chat: (headers = {}) =>
          app.inject({
            method: "POST",
            url: "/v1/chat",
            headers: { authorization: "Bearer demo-customer-001", ...headers },
            payload: { message: "what is my balance?" },
          }),
        inbound: (externalMessageId, headers = {}) => {
          const signed = signedInbound(externalMessageId, timestamp);
          return app.inject({ ...signed, headers: { ...signed.headers, ...headers } });
        },
        publicMessage: (messageId, headers = {}) =>
          publicCall(
            "/conversations/c-1/messages",
            { id: messageId, body: "what is my balance?" },
            headers,
          ),
        releaseFillers: () => {
          for (const filler of fillers.splice(0)) filler.release();
        },
      });
    } finally {
      held.release();
      await app.close();
    }
  });
}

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

async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function timed<T>(run: () => Promise<T>): Promise<{ result: T; tookMs: number }> {
  const startedAt = Date.now();
  const result = await run();
  return { result, tookMs: Date.now() - startedAt };
}

test(
  "at the limit, the next turn on every door gets 503 overloaded with Retry-After, at once",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withDoors(
      { max: 1, holdTraces: true },
      async ({ slots, release, chat, inbound, publicMessage }) => {
        const running = chat();
        await until(() => slots.inFlight === 1, "the first turn to take its slot");

        const refusedChat = await timed(() => chat());
        assert.equal(refusedChat.result.statusCode, 503, refusedChat.result.body);
        const chatBody = refusedChat.result.json() as { errorClass: string; retryable: boolean };
        assert.equal(chatBody.errorClass, "overloaded");
        assert.equal(chatBody.retryable, true);
        assert.equal(
          refusedChat.result.headers["retry-after"],
          String(OVERLOADED_RETRY_AFTER_SECONDS),
        );
        assert.ok(
          refusedChat.tookMs < FAST_REFUSAL_MS,
          `chat refused after ${refusedChat.tookMs} ms`,
        );

        // One count for the process: a chat turn fills it for inbound and the public API too.
        const refusedInbound = await timed(() => inbound(randomUUID()));
        assert.equal(refusedInbound.result.statusCode, 503, refusedInbound.result.body);
        assert.equal(refusedInbound.result.json().errorClass, "overloaded");
        assert.equal(
          refusedInbound.result.headers["retry-after"],
          String(OVERLOADED_RETRY_AFTER_SECONDS),
        );
        assert.ok(
          refusedInbound.tookMs < FAST_REFUSAL_MS,
          `inbound refused after ${refusedInbound.tookMs} ms`,
        );

        const refusedPublic = await timed(() => publicMessage("m-refused"));
        assert.equal(refusedPublic.result.statusCode, 503, refusedPublic.result.body);
        const publicBody = refusedPublic.result.json() as {
          code: string;
          details: { retryable: boolean };
        };
        assert.equal(publicBody.code, "unavailable");
        assert.equal(publicBody.details.retryable, true);
        assert.equal(
          refusedPublic.result.headers["retry-after"],
          String(OVERLOADED_RETRY_AFTER_SECONDS),
        );
        assert.ok(
          refusedPublic.tookMs < FAST_REFUSAL_MS,
          `public API refused after ${refusedPublic.tookMs} ms`,
        );

        assert.equal(slots.inFlight, 1, "refusals take no slot");
        release();
        assert.equal((await running).statusCode, 200);
        assert.equal(slots.inFlight, 0);
      },
    );
  },
);

test("the slot comes back after a served turn on every door", async () => {
  await withDoors({ max: 1 }, async ({ slots, chat, inbound, publicMessage }) => {
    assert.equal((await chat()).statusCode, 200);
    assert.equal(slots.inFlight, 0);
    assert.equal((await inbound(randomUUID())).statusCode, 200);
    assert.equal(slots.inFlight, 0);
    const served = await publicMessage("m-ok");
    assert.equal(served.statusCode, 200, served.body);
    assert.equal(slots.inFlight, 0);
  });
});

test("the slot comes back when the handler fails with an unexpected error", async () => {
  await withDoors({ max: 1, turnTelemetry: throwingTelemetry }, async (doors) => {
    assert.equal((await doors.chat()).statusCode, 500);
    assert.equal(doors.slots.inFlight, 0, "chat");
    assert.equal((await doors.inbound(randomUUID())).statusCode, 500);
    assert.equal(doors.slots.inFlight, 0, "inbound");
    assert.equal((await doors.publicMessage("m-boom")).statusCode, 500);
    assert.equal(doors.slots.inFlight, 0, "public API");
  });
});

test("the slot comes back when the turn runs out of time", async () => {
  await withDoors({ max: 1, turnDeadlineMs: 50, hangClassifier: true }, async (doors) => {
    const response = await doors.chat();
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().errorClass, "turn_deadline");
    assert.equal(doors.slots.inFlight, 0, "chat");
    await doors.inbound(randomUUID());
    assert.equal(doors.slots.inFlight, 0, "inbound");
    await doors.publicMessage("m-late");
    assert.equal(doors.slots.inFlight, 0, "public API");
  });
});

test(
  "the slot comes back after the trace wait's 503 (audit persistence unavailable)",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withDoors(
      { max: 3, holdTraces: true },
      async ({ slots, chat, inbound, publicMessage }) => {
        const [chatReply, inboundReply, publicReply] = await Promise.all([
          chat(),
          inbound(randomUUID()),
          publicMessage("m-frozen"),
        ]);
        assert.equal(chatReply.statusCode, 503);
        assert.equal(chatReply.json().error, "audit persistence unavailable");
        assert.equal(inboundReply.statusCode, 503);
        assert.equal(publicReply.statusCode, 503);
        assert.equal(slots.inFlight, 0);
      },
    );
  },
);

test(
  "a caller who goes away keeps the slot until the turn ends, then it comes back",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    await withDoors({ max: 1, holdTraces: true }, async ({ app, slots, release }) => {
      await app.listen({ port: 0, host: "127.0.0.1" });
      const { port } = app.server.address() as AddressInfo;
      const sent = httpRequest({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
      });
      sent.on("error", () => undefined);
      sent.end(JSON.stringify({ message: "what is my balance?" }));
      await until(() => slots.inFlight === 1, "the turn to take its slot");
      sent.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(slots.inFlight, 1, "the turn is still work in the process");
      release();
      await until(() => slots.inFlight === 0, "the slot to come back");
    });
  },
);

for (const point of REFUSAL_POINTS) {
  test(`a refused inbound message (${point.name}) can be sent again and is answered, then refused as a replay`, async () => {
    await withDoors({ max: 1 }, async ({ slots, inbound, releaseFillers }) => {
      const filler = point.fill(slots);
      const id = randomUUID();
      const refused = await inbound(id, point.headers);
      assert.equal(refused.statusCode, 503, refused.body);
      assert.equal(refused.json().errorClass, "overloaded");
      filler?.release();
      releaseFillers();
      assert.equal(slots.inFlight, 0);
      const retry = await inbound(id);
      assert.equal(retry.statusCode, 200, retry.body);
      assert.equal((await inbound(id)).statusCode, 409, "a served message is still a replay");
    });
  });

  test(`a refused public API message (${point.name}) can be sent again with the same id and is answered`, async () => {
    await withDoors({ max: 1 }, async ({ slots, publicMessage, releaseFillers }) => {
      const filler = point.fill(slots);
      const refused = await publicMessage("m-again", point.headers);
      assert.equal(refused.statusCode, 503, refused.body);
      assert.equal(refused.headers["retry-after"], String(OVERLOADED_RETRY_AFTER_SECONDS));
      filler?.release();
      releaseFillers();
      assert.equal(slots.inFlight, 0);
      const retry = await publicMessage("m-again");
      assert.equal(retry.statusCode, 200, retry.body);
      assert.equal(retry.headers["idempotent-replayed"], undefined, "answered, not replayed");
      const again = await publicMessage("m-again");
      assert.equal(again.headers["idempotent-replayed"], "true", "the answer is now kept");
    });
  });

  test(`a refused web chat turn (${point.name}) with an Idempotency-Key runs when sent again`, async () => {
    await withDoors({ max: 1 }, async ({ slots, chat, releaseFillers }) => {
      const filler = point.fill(slots);
      const key = { "idempotency-key": `turn-${randomUUID()}` };
      const refused = await chat({ ...key, ...point.headers });
      assert.equal(refused.statusCode, 503, refused.body);
      assert.equal(refused.json().errorClass, "overloaded");
      filler?.release();
      releaseFillers();
      assert.equal(slots.inFlight, 0);
      const retry = await chat(key);
      assert.equal(retry.statusCode, 200, retry.body);
      assert.equal(retry.headers["idempotent-replayed"], undefined, "run, not the 503 replayed");
    });
  });
}

test("the early check refuses before sign-in: a full process does no work for any caller", async () => {
  await withDoors({ max: 1 }, async ({ app, slots }) => {
    const filler = slots.tryAcquire();
    const unsigned = await app.inject({
      method: "POST",
      url: "/v1/chat",
      payload: { message: "hi" },
    });
    assert.equal(unsigned.statusCode, 503, "not 401: nothing was checked");
    assert.equal(unsigned.json().errorClass, "overloaded");
    filler?.release();
    const after = await app.inject({ method: "POST", url: "/v1/chat", payload: { message: "hi" } });
    assert.equal(after.statusCode, 401, "with room, the request goes on to sign-in");
  });
});
