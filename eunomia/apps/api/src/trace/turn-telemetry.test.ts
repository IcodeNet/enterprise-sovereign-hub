import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { maskTraceData } from "./trace-mask.js";
import {
  stepOutput,
  stepSpanName,
  type StepSpanInfo,
  type TurnTelemetry,
  type TurnTraceStart,
} from "./turn-telemetry.js";

/** Records what the routes hand to the tracing port, without any exporter. */
function recordingTelemetry() {
  const starts: TurnTraceStart[] = [];
  const steps: StepSpanInfo[] = [];
  const finishes: Array<{ output: unknown; metadata: Record<string, string> }> = [];
  const telemetry: TurnTelemetry = {
    inTurn: (start, fn) => {
      starts.push(start);
      return fn({ finish: (output, metadata) => finishes.push({ output, metadata }) });
    },
    aroundStep: (step, run) => {
      steps.push(step);
      return run();
    },
    flush: async () => undefined,
  };
  return { telemetry, starts, steps, finishes };
}

async function chat(
  telemetry: TurnTelemetry,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: { traceId?: string } }> {
  let result: { status: number; body: { traceId?: string } } | undefined;
  await withTempDir("eunomia-telemetry-test-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      turnTelemetry: telemetry,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload,
      });
      result = { status: response.statusCode, body: response.json() };
    } finally {
      await app.close();
    }
  });
  assert.ok(result);
  return result;
}

const CONVERSATION = "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11";

test("a chat turn is traced as part of its conversation, with every step numbered in order", async () => {
  const { telemetry, starts, steps, finishes } = recordingTelemetry();
  const { status, body } = await chat(telemetry, {
    message: "What is my balance?",
    conversationId: CONVERSATION,
  });
  assert.equal(status, 200);
  assert.equal(starts.length, 1);
  assert.equal(starts[0]?.sessionId, CONVERSATION);
  assert.equal(starts[0]?.traceId, body.traceId);
  assert.equal(starts[0]?.channel, "chat");
  assert.deepEqual(
    steps.map((step) => stepSpanName(step.position, step.id)),
    [
      "01 screen-input",
      "02 check-spend",
      "03 classify-intent",
      "04 check-policy",
      "05 require-consent",
      "06 offer-write",
      "07 approval-checkpoint",
      "08 run-tool",
      "09 compose-reply",
      "10 verify-output",
      "11 serve-reply",
    ],
  );
  assert.equal(finishes[0]?.metadata.intent, "balance");
  assert.equal(finishes[0]?.metadata.outcome, "reply_served");
});

test("a turn with no conversation id is its own one-turn session", async () => {
  const { telemetry, starts } = recordingTelemetry();
  const { body } = await chat(telemetry, { message: "What is my balance?" });
  assert.equal(starts[0]?.sessionId, body.traceId);
});

test("a conversation id that is not a UUID is refused before any turn runs", async () => {
  const { telemetry, starts } = recordingTelemetry();
  const { status } = await chat(telemetry, { message: "hi", conversationId: "x".repeat(300) });
  assert.equal(status, 400);
  assert.equal(starts.length, 0);
});

test("a step span shows what the step changed and how it ended, not the whole context again", () => {
  const before = { message: "hi", history: [] };
  // The step input has the channel wiring stripped; the step's own ctx still carries it.
  const output = stepOutput(before, {
    kind: "continue",
    ctx: {
      ...before,
      channel: { liveModels: "configured" },
      classification: { intent: "balance" },
    },
  });
  assert.deepEqual(output, {
    kind: "continue",
    changed: { classification: { intent: "balance" } },
  });
});

test("trace data is masked: personal fields whole, patterns in free text, figures kept", () => {
  const masked = maskTraceData({
    message: "I'm alex@example.com, account 12345678, sort code 12-34-56, call 07700 900123",
    email: "alex@example.com",
    sortCode: "12-34-56",
    reply: "You hold £60,000.00 at 4.1%; £85,000 was the limit before 1 December 2025.",
    nested: { fullName: "Alex Example", product: "Easy Access Saver" },
  }) as Record<string, unknown>;
  assert.equal(
    masked.message,
    "I'm [email], account [account-number], sort code [sort-code], call [phone]",
  );
  assert.equal(masked.email, "[masked]");
  assert.equal(masked.sortCode, "[masked]");
  assert.equal(
    masked.reply,
    "You hold £60,000.00 at 4.1%; £85,000 was the limit before 1 December 2025.",
  );
  assert.deepEqual(masked.nested, { fullName: "[masked]", product: "Easy Access Saver" });
});
