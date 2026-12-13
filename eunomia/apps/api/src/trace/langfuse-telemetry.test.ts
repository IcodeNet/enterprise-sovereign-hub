import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { getAccountDetails } from "@eunomia/tools";
import { createLangfuseTelemetry, turnTags } from "./langfuse-telemetry.js";
import { DEFAULT_TRACE_IDENTITY } from "./langfuse-sink.js";
import { VERIFIER_SET_VERSION } from "../verify/verifier-set.js";

/**
 * Runs the real Langfuse SDK with an in-memory exporter in place of the
 * network, and reads back the spans exactly as they would be sent.
 */
test("the SDK exports one turn as a session-tagged root, numbered steps and nested generations, masked", async () => {
  const exporter = new InMemorySpanExporter();
  const telemetry = createLangfuseTelemetry(
    {
      host: "http://langfuse.invalid",
      publicKey: "pk-test",
      secretKey: "sk-test",
      identity: DEFAULT_TRACE_IDENTITY,
    },
    { environment: "evals", exporter },
  );
  const traceId = "b470eade-2399-42b7-a944-d6b53e812fa8";

  await telemetry.inTurn(
    {
      traceId,
      sessionId: "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11",
      customerId: "customer-001",
      channel: "chat",
      turnNumber: 3,
      input: [{ role: "user", content: "my email is alex@example.com, what is my balance?" }],
    },
    async (root) => {
      await telemetry.aroundStep(
        { id: "classify-intent", position: 2, input: { message: "hi" } },
        async () => ({
          kind: "continue",
          ctx: { message: "hi", classification: { intent: "balance" } },
          records: [
            {
              kind: "llm_call",
              call: {
                purpose: "classify",
                provider: "openai",
                model: "qwen3.5",
                status: "ok",
                durationMs: 120,
                attempts: 1,
                tokensIn: 50,
                tokensOut: 5,
                confidence: 0.92,
                error: null,
              },
            },
          ],
        }),
      );
      root.finish([{ role: "assistant", content: "You have £4,000.00." }], {
        intent: "balance",
        outcome: "reply_served",
      });
    },
  );
  await telemetry.flush();

  const spans = exporter.getFinishedSpans();
  const byName = (name: string) => spans.find((span) => span.name === name) as ReadableSpan;
  const root = byName("chat-turn");
  const step = byName("02 classify-intent");
  const generation = byName("classify:qwen3.5");
  assert.ok(root && step && generation, `spans: ${spans.map((s) => s.name).join(", ")}`);

  // One trace, under the turn's own id; the step under the root, the generation under the step.
  for (const span of [root, step, generation]) {
    assert.equal(span.spanContext().traceId, traceId.replaceAll("-", ""));
  }
  assert.equal(step.parentSpanContext?.spanId, root.spanContext().spanId);
  assert.equal(generation.parentSpanContext?.spanId, step.spanContext().spanId);

  // Every span carries the session and user, so Langfuse's Sessions view can group the turns.
  for (const span of [root, step, generation]) {
    assert.equal(span.attributes["session.id"], "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11");
    assert.equal(span.attributes["user.id"], "customer-001");
  }
  assert.equal(root.attributes["langfuse.environment"], "evals");
  assert.equal(generation.attributes["langfuse.observation.type"], "generation");

  // Input and output are sent, and masked on the way out.
  const rootInput = String(root.attributes["langfuse.observation.input"]);
  assert.match(rootInput, /\[email\]/);
  assert.doesNotMatch(rootInput, /alex@example\.com/);
  assert.match(String(root.attributes["langfuse.observation.output"]), /£4,000\.00/);
  assert.match(String(step.attributes["langfuse.observation.output"]), /"intent":"balance"/);

  /**
   * Langfuse v4's Sessions view replays a conversation from each trace's root
   * observation (no parent), as role-labelled messages. With a made-up parent
   * span the session showed "This trace has no messages" (owner report 2026-11-04).
   */
  assert.equal(root.parentSpanContext, undefined, "the turn span is the trace's root");
  // What produced the turn (roadmap 11); the SDK stores metadata values as JSON strings.
  assert.match(
    String(root.attributes["langfuse.trace.metadata.composePromptVersion"]),
    /^"[0-9a-f]{8}"$/,
  );
  assert.match(
    String(root.attributes["langfuse.trace.metadata.classifyPromptVersion"]),
    /^"[0-9a-f]{8}"$/,
  );
  assert.match(String(root.attributes["langfuse.trace.metadata.dataVersion"]), /^"mock-data-/);
  assert.equal(
    root.attributes["langfuse.trace.metadata.verifierSetVersion"],
    JSON.stringify(VERIFIER_SET_VERSION),
  );
  assert.equal(root.attributes["langfuse.release"], "dev");
  // The turn's place in the conversation, as a tag Langfuse lists sort by.
  assert.deepEqual(root.attributes["langfuse.trace.tags"], ["chat", "turn-03"]);
  assert.match(rootInput, /^\[\{"role":"user","content":/);
  assert.match(String(root.attributes["langfuse.observation.output"]), /^\[\{"role":"assistant"/);
});

/**
 * Owner ask 2026-11-04: everything a turn did is visible in Langfuse for an
 * audit: each tool call with its input and output, each model call with the
 * prompt it was sent and its reply, and each check of the reply with its
 * verdict, each nested under the numbered step that made it.
 */
test("tool calls, model prompts and replies, and reply checks are all observations under their step", async () => {
  const exporter = new InMemorySpanExporter();
  const telemetry = createLangfuseTelemetry(
    {
      host: "http://langfuse.invalid",
      publicKey: "pk-test",
      secretKey: "sk-test",
      identity: DEFAULT_TRACE_IDENTITY,
    },
    { environment: "evals", exporter },
  );
  await telemetry.inTurn(
    {
      traceId: "0c7f9a52-3f1e-4b8e-9a51-6a3c1d2e4f60",
      sessionId: "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11",
      customerId: "customer-001",
      channel: "chat",
      turnNumber: 1,
      input: [{ role: "user", content: "What is my balance?" }],
    },
    async (root) => {
      await telemetry.aroundStep({ id: "run-tool", position: 7, input: {} }, async () => {
        await getAccountDetails.execute({}, { customerId: "customer-001" });
        return { kind: "continue", ctx: {}, records: [] };
      });
      await telemetry.aroundStep({ id: "compose-reply", position: 8, input: {} }, async () => ({
        kind: "continue",
        ctx: {},
        records: [
          {
            kind: "llm_call",
            call: {
              purpose: "compose",
              provider: "ollama",
              model: "ollama:mistral",
              status: "ok",
              durationMs: 900,
              attempts: 1,
              tokensIn: 400,
              tokensOut: 30,
              confidence: null,
              error: null,
              exchange: {
                prompt: [
                  { role: "system", content: "Tool evidence for this customer: ..." },
                  { role: "user", content: "What is my balance?" },
                ],
                reply: "Your total balance is £272,500.00.",
              },
            },
          },
        ],
      }));
      await telemetry.aroundStep({ id: "verify-output", position: 9, input: {} }, async () => ({
        kind: "continue",
        ctx: {},
        records: [
          {
            kind: "verifier",
            reply: "Your total balance is £272,500.00.",
            verdict: {
              verifierId: "grounding-figures",
              kind: "deterministic",
              passed: false,
              category: "ungrounded_number",
              reason: "not in evidence: £272,500.00",
            },
          },
        ],
      }));
      root.finish([{ role: "assistant", content: "You have £157,500.00." }], {
        outcome: "reply_served",
      });
    },
  );
  await telemetry.flush();

  const spans = exporter.getFinishedSpans();
  const byName = (name: string) => spans.find((span) => span.name === name) as ReadableSpan;
  const runTool = byName("07 run-tool");
  const tool = byName("tool:getAccountDetails");
  const compose = byName("08 compose-reply");
  const generation = byName("compose:ollama:mistral");
  const verify = byName("09 verify-output");
  const check = byName("verify:grounding-figures");
  assert.ok(tool && generation && check, `spans: ${spans.map((s) => s.name).join(", ")}`);

  assert.equal(tool.parentSpanContext?.spanId, runTool.spanContext().spanId);
  assert.equal(tool.attributes["langfuse.observation.type"], "tool");
  assert.match(String(tool.attributes["langfuse.observation.output"]), /"evidence"|acc-1001/);

  assert.equal(generation.parentSpanContext?.spanId, compose.spanContext().spanId);
  assert.match(String(generation.attributes["langfuse.observation.input"]), /"role":"system"/);
  assert.match(String(generation.attributes["langfuse.observation.output"]), /272,500/);

  assert.equal(check.parentSpanContext?.spanId, verify.spanContext().spanId);
  assert.equal(check.attributes["langfuse.observation.type"], "evaluator");
  assert.equal(check.attributes["langfuse.observation.level"], "WARNING");
  assert.match(String(check.attributes["langfuse.observation.output"]), /"passed":false/);
});

/** Milliseconds, as Langfuse stores them (it keeps no finer time). */
const ms = (span: ReadableSpan) => Math.floor(span.startTime[0] * 1000 + span.startTime[1] / 1e6);
const endMs = (span: ReadableSpan) => Math.floor(span.endTime[0] * 1000 + span.endTime[1] / 1e6);

/**
 * Owner report 2026-11-04: Langfuse showed steps as 01, 05, 06, 07, 03...
 * because six steps started in the same millisecond and Langfuse orders by
 * start time, to the millisecond. Ten instant steps must still come out in
 * order, each child no earlier than its step, and nothing ending before it starts.
 */
test("instant steps keep their order to the millisecond, and children never start before their step", async () => {
  const exporter = new InMemorySpanExporter();
  const telemetry = createLangfuseTelemetry(
    {
      host: "http://langfuse.invalid",
      publicKey: "pk-test",
      secretKey: "sk-test",
      identity: DEFAULT_TRACE_IDENTITY,
    },
    { environment: "evals", exporter },
  );
  await telemetry.inTurn(
    {
      traceId: "5d0c1b8e-7a64-4f0e-9c1a-2b3c4d5e6f70",
      sessionId: "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11",
      customerId: "customer-001",
      channel: "chat",
      input: [{ role: "user", content: "What is my balance?" }],
    },
    async (root) => {
      for (let position = 1; position <= 10; position += 1) {
        await telemetry.aroundStep({ id: `step-${position}`, position, input: {} }, async () => {
          if (position === 7) await getAccountDetails.execute({}, { customerId: "customer-001" });
          return { kind: "continue", ctx: {}, records: [] };
        });
      }
      root.finish([{ role: "assistant", content: "done" }], {});
    },
  );
  await telemetry.flush();

  const spans = exporter.getFinishedSpans();
  const steps = spans
    .filter((span) => /^\d\d step-/.test(span.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(steps.length, 10);
  for (let i = 1; i < steps.length; i += 1) {
    assert.ok(
      ms(steps[i]!) > ms(steps[i - 1]!),
      `${steps[i]!.name} starts after ${steps[i - 1]!.name}`,
    );
  }
  for (const span of spans) assert.ok(endMs(span) >= ms(span), `${span.name} ends after it starts`);
  const tool = spans.find((span) => span.name === "tool:getAccountDetails")!;
  assert.ok(ms(tool) >= ms(steps[6]!), "the tool call starts no earlier than step 07");
});

test("a turn recorded to an experiment carries its tag, so Langfuse can filter the experiment's turns", () => {
  assert.deepEqual(
    turnTags({ channel: "chat", turnNumber: 3, experimentId: "2026-11-06-fscs-limit" }),
    ["chat", "turn-03", "experiment:2026-11-06-fscs-limit"],
  );
  assert.deepEqual(turnTags({ channel: "inbound" }), ["inbound"]);
});
