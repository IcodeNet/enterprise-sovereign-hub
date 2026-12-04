import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TRACE_IDENTITY,
  LangfuseSink,
  TURN_TRACE_NAME,
  buildOtlpTrace,
  buildScores,
  langfuseConfigFromEnv,
} from "./langfuse-sink.js";
import { TraceService } from "./service.js";
import type { TraceRecord, TraceStore } from "./store.js";

const record: TraceRecord = {
  traceId: "trace-1",
  turnId: "trace-1",
  customerId: "customer-001",
  intent: "balance",
  outcome: "reply_served",
  latencyMs: 250,
  tokensIn: null,
  tokensOut: null,
  model: "rule",
  toolName: "getAccountDetails",
  policyDecision: "allow",
  degradationReason: null,
  classifierPrimaryAttempted: null,
  classifierPrimaryAttempts: null,
  classifierFallbackUsed: null,
  errorClass: null,
  createdAt: "2026-11-01T10:00:00.250Z",
};

const config = {
  host: "http://localhost:3001",
  publicKey: "pk",
  secretKey: "sk",
  identity: DEFAULT_TRACE_IDENTITY,
};

function memoryStore(): TraceStore {
  let rows: TraceRecord[] = [];
  return { list: async () => rows, save: async (next) => void (rows = next) } as TraceStore;
}

test("langfuse stays off unless host and both keys are set", () => {
  assert.equal(langfuseConfigFromEnv({}), null);
  assert.equal(
    langfuseConfigFromEnv({ LANGFUSE_HOST: "http://x", LANGFUSE_PUBLIC_KEY: "pk" }),
    null,
  );
  assert.deepEqual(
    langfuseConfigFromEnv({
      LANGFUSE_HOST: "http://localhost:3001/",
      LANGFUSE_PUBLIC_KEY: "pk",
      LANGFUSE_SECRET_KEY: "sk",
    }),
    config,
  );
});

test("otlp trace is keyed by the dash-free trace id, with timing and metadata only", () => {
  const span = buildOtlpTrace(record).resourceSpans[0]?.scopeSpans[0]?.spans[0];

  assert.equal(span?.traceId, "trace1");
  assert.equal(span?.name, "getAccountDetails");
  assert.equal(
    span?.startTimeUnixNano,
    String(BigInt(Date.parse("2026-11-01T10:00:00.000Z")) * 1_000_000n),
  );
  assert.doesNotMatch(JSON.stringify(span), /reply text|"message"/i);
});

function attribute(attributes: readonly { key: string; value: object }[], key: string) {
  const value = attributes.find((a) => a.key === key)?.value;
  return value && "stringValue" in value ? value.stringValue : undefined;
}

test("trace names are neutral; the assistant name and service name come from config", () => {
  const neutral = buildOtlpTrace(record).resourceSpans[0];
  assert.equal(TURN_TRACE_NAME, "chat-turn");
  assert.equal(
    attribute(neutral?.scopeSpans[0]?.spans[0]?.attributes ?? [], "langfuse.trace.name"),
    "chat-turn",
  );
  assert.equal(attribute(neutral?.resource.attributes ?? [], "service.name"), "agent-api");
  assert.equal(neutral?.scopeSpans[0]?.scope.name, "langfuse-sink");

  const branded = langfuseConfigFromEnv({
    LANGFUSE_HOST: "http://x",
    LANGFUSE_PUBLIC_KEY: "pk",
    LANGFUSE_SECRET_KEY: "sk",
    OTEL_SERVICE_NAME: "penny-api",
    EUNOMIA_ASSISTANT_NAME: "Penny",
  });
  const trace = buildOtlpTrace(record, branded?.identity).resourceSpans[0];
  const spanAttributes = trace?.scopeSpans[0]?.spans[0]?.attributes ?? [];
  assert.equal(attribute(spanAttributes, "langfuse.trace.name"), "chat-turn");
  assert.equal(attribute(spanAttributes, "gen_ai.agent.name"), "Penny");
  assert.equal(attribute(trace?.resource.attributes ?? [], "service.name"), "penny-api");
});

test("scores reflect served and policy outcomes", () => {
  assert.deepEqual(
    buildScores(record).map((score) => [score.name, score.value]),
    [
      ["reply_served", 1],
      ["policy_allowed", 1],
    ],
  );
  assert.deepEqual(
    buildScores({ ...record, outcome: "blocked", policyDecision: "deny" }).map((s) => s.value),
    [0, 0],
  );
});

test("sink posts the trace then each score with basic auth", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const sink = new LangfuseSink(config, async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  });

  sink.publish(record);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "http://localhost:3001/api/public/otel/v1/traces",
      "http://localhost:3001/api/public/scores",
      "http://localhost:3001/api/public/scores",
    ],
  );
  const firstHeaders = calls[0]?.init.headers as Record<string, string> | undefined;
  assert.equal(firstHeaders?.authorization, `Basic ${Buffer.from("pk:sk").toString("base64")}`);
});

test("a failing Langfuse never breaks recording a turn", async () => {
  const errors: unknown[] = [];
  const sink = new LangfuseSink(
    config,
    async () => {
      throw new Error("connection refused");
    },
    (error) => errors.push(error),
  );
  const service = new TraceService(memoryStore(), sink);

  const saved = await service.record({ traceId: "t", customerId: "c", intent: "balance" });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(saved.traceId, "t");
  assert.equal(errors.length, 1);
});

test("each live-model request becomes a child generation span with usage and no content", () => {
  const withCalls: TraceRecord = {
    ...record,
    llmCalls: [
      {
        purpose: "classify",
        provider: "openai",
        model: "gpt-4o-mini",
        status: "ok",
        durationMs: 40,
        attempts: 1,
        tokensIn: 30,
        tokensOut: 5,
        confidence: 0.4,
        error: null,
      },
      {
        purpose: "compose",
        provider: "azure",
        model: "azure:big",
        status: "error",
        durationMs: 90,
        attempts: 1,
        tokensIn: null,
        tokensOut: null,
        confidence: null,
        error: "online model returned HTTP 429",
      },
    ],
  };
  const spans = buildOtlpTrace(withCalls).resourceSpans[0]?.scopeSpans[0]?.spans ?? [];
  const [root, classify, compose] = spans;

  assert.equal(spans.length, 3);
  assert.equal((classify as { parentSpanId?: string }).parentSpanId, root?.spanId);
  assert.equal(classify?.traceId, root?.traceId);
  const attr = (span: typeof classify, key: string) =>
    span?.attributes.find((a) => a.key === key)?.value;
  assert.deepEqual(attr(classify, "langfuse.observation.type"), { stringValue: "generation" });
  assert.deepEqual(attr(classify, "langfuse.observation.model.name"), {
    stringValue: "gpt-4o-mini",
  });
  assert.deepEqual(attr(classify, "langfuse.observation.usage_details"), {
    stringValue: JSON.stringify({ input: 30, output: 5 }),
  });
  assert.deepEqual(attr(compose, "langfuse.observation.level"), { stringValue: "ERROR" });
  assert.equal(attr(compose, "langfuse.observation.usage_details"), undefined);
  assert.equal(JSON.stringify(spans).includes("balance of"), false);
});

const callWithTokens = (tokensIn: number, tokensOut: number) => ({
  purpose: "compose" as const,
  provider: "openai" as const,
  model: "gpt-4o",
  status: "ok" as const,
  durationMs: 1,
  attempts: 1,
  tokensIn,
  tokensOut,
  confidence: null,
  error: null,
});

test("trace records sum token usage across live-model calls", async () => {
  const service = new TraceService(memoryStore());
  const saved = await service.record({
    traceId: "t-2",
    customerId: "customer-001",
    intent: "balance",
    llmCalls: [callWithTokens(10, 2), callWithTokens(20, 3)],
  });
  assert.equal(saved.tokensIn, 30);
  assert.equal(saved.tokensOut, 5);
});

test("the local trace file never keeps a model's prompt or reply", async () => {
  const store = memoryStore();
  const service = new TraceService(store);
  await service.record({
    traceId: "t-3",
    customerId: "customer-001",
    intent: "balance",
    llmCalls: [
      {
        ...callWithTokens(10, 2),
        exchange: {
          prompt: [{ role: "user", content: "my email is alex@example.com" }],
          reply: "You have £4,000.00.",
        },
      },
    ],
  });
  const saved = JSON.stringify(await store.list());
  assert.doesNotMatch(saved, /alex@example\.com|£4,000\.00|exchange/);
  assert.match(saved, /"tokensIn":10/);
});

test("a turn with recorded consent carries it to Langfuse as trace metadata", () => {
  const otlp = buildOtlpTrace({
    traceId: "11111111-2222-3333-4444-555555555555",
    turnId: "11111111-2222-3333-4444-555555555555",
    customerId: "customer-001",
    intent: "portfolio",
    outcome: "approval_checkpoint",
    latencyMs: 12,
    tokensIn: null,
    tokensOut: null,
    model: "rule",
    toolName: null,
    policyDecision: "allow",
    degradationReason: null,
    classifierPrimaryAttempted: false,
    classifierPrimaryAttempts: 0,
    classifierFallbackUsed: false,
    errorClass: null,
    consent: {
      consentId: "consent-1",
      type: "portfolio-spread",
      version: "portfolio-spread/v1",
      riskProfile: "balanced",
      includeIsa: false,
      recordedAt: "2026-11-02T10:00:00.000Z",
    },
    createdAt: "2026-11-02T10:00:00.012Z",
  });
  const text = JSON.stringify(otlp);
  assert.match(text, /consentVersion","value":\{"stringValue":"portfolio-spread\/v1"/);
  assert.match(text, /consentId","value":\{"stringValue":"consent-1"/);
});

test("a score refused by a passing 429 or 503 is sent again; a rejected one (400) is not", async () => {
  const noWait = { attempts: 3, sleep: async () => {} };
  const answers = [503, 429, 200];
  const seen: number[] = [];
  const retried = new LangfuseSink(
    config,
    async () => {
      const status = answers.shift() ?? 200;
      seen.push(status);
      return {
        ok: status < 300,
        status,
        headers: new Headers(status === 429 ? { "retry-after": "1" } : {}),
      };
    },
    () => undefined,
    { spans: false },
    noWait,
  );
  retried.publish(record);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(
    seen.slice(0, 3),
    [503, 429, 200],
    "the first score got through on the third send",
  );

  const errors: unknown[] = [];
  let calls = 0;
  const rejected = new LangfuseSink(
    config,
    async () => {
      calls += 1;
      return { ok: false, status: 400 };
    },
    (error) => errors.push(error),
    { spans: false },
    noWait,
  );
  rejected.publish(record);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, 1, "a 400 is not sent again");
  assert.equal(errors.length, 1);
});
