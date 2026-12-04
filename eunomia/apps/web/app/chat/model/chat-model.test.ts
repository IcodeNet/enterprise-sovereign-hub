import assert from "node:assert/strict";
import test from "node:test";
import { buildChallengeRequest } from "./challenge";
import { parseSseEvent } from "./sse";
import { authHeaders, ROUTES } from "./api";
import { consentSummary, postChat } from "./chat-transport";
import { nextRetryDelayMs } from "./retry";

test("parseSseEvent reads the data line and ignores other lines", () => {
  const event = parseSseEvent(
    'event: x\nid: 1\ndata: {"type":"connected","customerId":"c1","traceId":"trace-123","timestamp":"t","message":"hi"}',
  );
  assert.equal(event?.type, "connected");
  assert.equal(event?.message, "hi");
  assert.equal(event?.traceId, "trace-123");
});

test("parseSseEvent returns null for comments and bad JSON instead of throwing", () => {
  assert.equal(parseSseEvent(": keep-alive"), null);
  assert.equal(parseSseEvent("data: {not json"), null);
});

test("buildChallengeRequest prefers the human-review options", () => {
  const request = buildChallengeRequest({
    path: "v1/challenges",
    method: "POST",
    traceId: "t",
    reasonOptions: ["incorrect-data", "needs-human-review"],
    requestedActionOptions: ["explain", "human-review"],
  });
  assert.deepEqual(request, {
    path: "/api/challenges",
    reason: "needs-human-review",
    requestedAction: "human-review",
  });
});

test("buildChallengeRequest keeps custom challenge paths unchanged", () => {
  const request = buildChallengeRequest({
    path: "/custom/challenges",
    method: "POST",
    traceId: "t",
    reasonOptions: ["other"],
    requestedActionOptions: ["explain"],
  });
  assert.equal(request.path, "/custom/challenges");
});

test("buildChallengeRequest falls back to the first option, then to safe defaults", () => {
  const first = buildChallengeRequest({
    path: "/v1/challenges",
    method: "POST",
    traceId: "t",
    reasonOptions: ["incorrect-data"],
    requestedActionOptions: ["explain"],
  });
  assert.equal(first.reason, "incorrect-data");
  assert.equal(first.requestedAction, "explain");

  const empty = buildChallengeRequest({
    path: "/v1/challenges",
    method: "POST",
    traceId: "t",
    reasonOptions: [],
    requestedActionOptions: [],
  });
  assert.equal(empty.reason, "other");
  assert.equal(empty.requestedAction, "explain");
});

test("authHeaders builds the bearer header and keeps extra headers", () => {
  assert.deepEqual(authHeaders("tok", { Accept: "text/event-stream" }), {
    Authorization: "Bearer tok",
    Accept: "text/event-stream",
  });
});

test("ROUTES.trace builds customer-scoped trace route", () => {
  assert.equal(ROUTES.trace("abc-123"), "/api/traces/abc-123");
});

test("ROUTES challenge and approval routes stay same-origin", () => {
  assert.equal(ROUTES.challenges, "/api/challenges");
  assert.equal(ROUTES.approval("ap-123"), "/api/approvals/ap-123");
});

test("retry delay grows with attempts but never exceeds 10 seconds", () => {
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const delay = nextRetryDelayMs(attempt);
    assert.ok(delay > 0 && delay <= 10_000);
  }
  assert.ok(nextRetryDelayMs(1) < 500);
});

test("postChat uses same-origin adapter route with bearer auth and message body", async () => {
  const calls: Array<{
    input: URL | RequestInfo;
    init: RequestInit | undefined;
  }> = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    calls.push({ input, init });
    return new Response(JSON.stringify({ reply: "ok", outcome: "reply_served" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const { response, body } = await postChat(
    "demo-customer-001",
    "what is my balance?",
    {},
    fakeFetch,
  );

  assert.equal(response.status, 200);
  assert.equal(body.reply, "ok");
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call.init);
  const headers = call.init.headers as Record<string, string>;
  assert.equal(String(call.input), "/api/chat");
  assert.equal(call.init.method, "POST");
  assert.equal(headers.Authorization, "Bearer demo-customer-001");
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(call.init.body, JSON.stringify({ message: "what is my balance?" }));
});

test("postChat sends the thread's conversation id, so traces group the thread", async () => {
  let sent = "";
  const fakeFetch: typeof fetch = async (_input, init) => {
    sent = String(init?.body);
    return new Response(JSON.stringify({ reply: "ok" }), { status: 200 });
  };
  const conversationId = "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11";
  await postChat("demo-customer-001", "hi", { conversationId }, fakeFetch);
  assert.equal(JSON.parse(sent).conversationId, conversationId);
});

test("postChat preserves upstream error payloads for UI handling", async () => {
  const { response, body } = await postChat(
    "invalid-token",
    "what is my balance?",
    {},
    async () =>
      new Response(JSON.stringify({ error: "invalid bearer token" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  );

  assert.equal(response.status, 401);
  assert.equal(body.error, "invalid bearer token");
});

test("postChat sends mode, model and history only for an online choice", async () => {
  const bodies: string[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    bodies.push(String(init?.body));
    return new Response("{}", { status: 200 });
  };
  const history = [{ role: "user" as const, content: "hi" }];

  await postChat("t", "q", { choice: { mode: "offline" }, history }, fakeFetch);
  await postChat(
    "t",
    "q",
    { choice: { mode: "online", model: "gpt-4o", label: "gpt-4o" }, history },
    fakeFetch,
  );

  assert.equal(bodies[0], JSON.stringify({ message: "q" }));
  assert.deepEqual(JSON.parse(bodies[1] ?? ""), {
    message: "q",
    mode: "online",
    model: "gpt-4o",
    history,
  });
});

test("postChat sends a ticked consent as structured data alongside the message", async () => {
  let sent: unknown;
  const fakeFetch: typeof fetch = async (_input, init) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ reply: "ok" }), { status: 200 });
  };
  const consent = {
    type: "portfolio-spread" as const,
    accepted: true as const,
    version: "portfolio-spread/v1",
    riskProfile: "balanced" as const,
    includeIsa: false,
  };
  await postChat(
    "demo-customer-001",
    "Spread my savings (balanced, ISA excluded)",
    { consent },
    fakeFetch,
  );
  assert.deepEqual(sent, { message: "Spread my savings (balanced, ISA excluded)", consent });
});

test("consentSummary words the customer's choice for the chat transcript", () => {
  assert.equal(consentSummary("balanced", false), "Spread my savings (balanced, ISA excluded)");
  assert.equal(consentSummary("growth", true), "Spread my savings (growth, ISA included)");
});
