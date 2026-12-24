import assert from "node:assert/strict";
import test from "node:test";
import {
  type TurnProgressCard,
  buildWaterfall,
  formatMs,
  llmCallLabel,
  observedSteps,
  progressStatusLabel,
  statusAfterApproval,
  statusFromOutcome,
  summarizeLlmCalls,
  truncateProgressQuery,
} from "./turn-progress";

function card(overrides: Partial<TurnProgressCard> = {}): TurnProgressCard {
  return {
    id: "t1",
    queryPreview: "what is my balance?",
    startedAt: "2026-10-06T00:00:00.000Z",
    status: "sending",
    apiReceived: false,
    ...overrides,
  };
}

function step(steps: ReturnType<typeof observedSteps>, label: string) {
  const found = steps.find((s) => s.label === label);
  assert.ok(found, `missing step ${label}`);
  return found;
}

test("statusFromOutcome treats only reply_served as completed", () => {
  assert.equal(statusFromOutcome("reply_served"), "completed");
  assert.equal(statusFromOutcome("approval_checkpoint"), "awaiting_approval");
  for (const outcome of ["input_blocked", "policy_denied", "output_blocked"] as const) {
    assert.equal(statusFromOutcome(outcome), "blocked");
  }
});

test("statusFromOutcome never reads a missing outcome as success", () => {
  assert.equal(statusFromOutcome(undefined), "unknown");
});

test("a sending card shows waiting steps and claims nothing about the API", () => {
  const steps = observedSteps(card());
  assert.deepEqual(step(steps, "API received"), {
    label: "API received",
    detail: "waiting",
    state: "pending",
  });
  assert.equal(step(steps, "Action policy").state, "pending");
  assert.equal(step(steps, "Tool action").detail, "waiting");
  assert.equal(step(steps, "Final outcome").state, "pending");
});

test("a served reply shows the tool and a done final outcome", () => {
  const steps = observedSteps(
    card({
      status: "completed",
      apiReceived: true,
      policyDecision: "allow",
      toolCalled: "getAccountDetails",
      outcome: "reply_served",
    }),
  );
  assert.equal(step(steps, "Action policy").detail, "allow");
  assert.equal(step(steps, "Tool action").detail, "getAccountDetails");
  assert.equal(step(steps, "Tool action").state, "done");
  assert.equal(step(steps, "Final outcome").detail, "Reply served");
  assert.equal(step(steps, "Final outcome").state, "done");
});

test("an approval checkpoint is awaiting, not blocked", () => {
  const steps = observedSteps(
    card({
      status: "awaiting_approval",
      apiReceived: true,
      policyDecision: "allow",
      toolCalled: null,
      outcome: "approval_checkpoint",
    }),
  );
  assert.equal(step(steps, "Final outcome").state, "awaiting");
});

test("a reviewer's decision moves an approval checkpoint card on from awaiting", () => {
  assert.equal(statusAfterApproval("executed"), "approved");
  assert.equal(statusAfterApproval("approved"), "approved");
  assert.equal(statusAfterApproval("executing"), "approved");
  assert.equal(statusAfterApproval("rejected"), "not_approved");
  assert.equal(statusAfterApproval("expired"), "approval_expired");
  assert.equal(statusAfterApproval("failed"), "failed");
  assert.equal(statusAfterApproval("pending"), "awaiting_approval");
  // 403/404: the record cannot be read, so the card does not claim an outcome.
  assert.equal(statusAfterApproval(null), "unknown");
});

test("an approved checkpoint reads as done and says how it ended", () => {
  const steps = observedSteps(
    card({
      status: "approved",
      apiReceived: true,
      policyDecision: "allow",
      toolCalled: null,
      outcome: "approval_checkpoint",
    }),
  );
  const final = step(steps, "Final outcome");
  assert.equal(final.state, "done");
  assert.equal(final.detail, "Approval checkpoint: approved by reviewer");
  assert.equal(progressStatusLabel("approved"), "Approved by reviewer");
});

/** The final-outcome step of a decided approval-checkpoint card. */
function ended(status: TurnProgressCard["status"]) {
  return step(
    observedSteps(
      card({ status, apiReceived: true, policyDecision: "allow", outcome: "approval_checkpoint" }),
    ),
    "Final outcome",
  );
}

test("a rejected checkpoint reads as blocked, an expired one as an error", () => {
  assert.equal(ended("not_approved").state, "blocked");
  assert.equal(ended("not_approved").detail, "Approval checkpoint: not approved");
  assert.equal(ended("approval_expired").state, "error");
  // While it waits, the detail stays the bare outcome.
  assert.equal(ended("awaiting_approval").detail, "Approval checkpoint");
});

test("input_blocked says the action policy was not evaluated", () => {
  const steps = observedSteps(
    card({
      status: "blocked",
      apiReceived: true,
      policyDecision: "deny",
      toolCalled: null,
      outcome: "input_blocked",
    }),
  );
  assert.deepEqual(step(steps, "Action policy"), {
    label: "Action policy",
    detail: "not evaluated",
    state: "skipped",
  });
  assert.equal(step(steps, "Final outcome").state, "blocked");
});

test("a network failure claims nothing was received, run, or decided", () => {
  const steps = observedSteps(card({ status: "failed", apiReceived: false }));
  assert.equal(step(steps, "API received").detail, "waiting");
  assert.equal(step(steps, "Action policy").detail, "unknown");
  assert.equal(step(steps, "Tool action").detail, "unknown");
  assert.equal(step(steps, "Tool action").state, "error");
  assert.equal(step(steps, "Final outcome").state, "error");
});

test("tool action says none only when the response reported an outcome", () => {
  const observed = observedSteps(
    card({ status: "completed", apiReceived: true, toolCalled: null, outcome: "reply_served" }),
  );
  assert.deepEqual(step(observed, "Tool action"), {
    label: "Tool action",
    detail: "none",
    state: "skipped",
  });

  const outcomeLess = observedSteps(
    card({ status: "unknown", apiReceived: true, toolCalled: null }),
  );
  assert.equal(step(outcomeLess, "Tool action").detail, "unknown");
});

test("a deny decision is shown as blocked", () => {
  const steps = observedSteps(
    card({
      status: "blocked",
      apiReceived: true,
      policyDecision: "deny",
      toolCalled: null,
      outcome: "policy_denied",
    }),
  );
  assert.equal(step(steps, "Action policy").state, "blocked");
});

test("labels and truncation", () => {
  assert.equal(progressStatusLabel("awaiting_approval"), "Awaiting approval");
  assert.equal(truncateProgressQuery("  short  ", 60), "short");
  const long = "x".repeat(100);
  const cut = truncateProgressQuery(long, 60);
  assert.equal(cut.length, 60);
  assert.ok(cut.endsWith("…"));
});

const telemetry = {
  latencyMs: 900,
  stages: {
    guardrail: { status: "ok", durationMs: 2 },
    classifier: { status: "ok", durationMs: 400 },
    policy: { status: "ok", durationMs: 0 },
    tool: { status: "skipped", durationMs: null },
    compose: { status: "ok", durationMs: 200 },
  },
  llmCalls: [],
} as const;

test("waterfall scales bars to the slowest stage and leaves skipped stages empty", () => {
  const rows = buildWaterfall({ ...telemetry, llmCalls: [] });
  assert.equal(rows.find((r) => r.stage === "classifier")?.widthPct, 100);
  assert.equal(rows.find((r) => r.stage === "compose")?.widthPct, 50);
  assert.equal(rows.find((r) => r.stage === "tool")?.widthPct, 0);
  assert.equal(rows.find((r) => r.stage === "guardrail")?.widthPct, 3);
});

test("llm summary totals tokens and counts failures; labels name the provider", () => {
  const base = {
    purpose: "compose",
    provider: "azure",
    model: "azure:big",
    attempts: 1,
    confidence: null,
    error: null,
  } as const;
  const summary = summarizeLlmCalls([
    { ...base, status: "ok", durationMs: 100, tokensIn: 10, tokensOut: 4 },
    { ...base, status: "error", durationMs: 50, tokensIn: null, tokensOut: null },
  ]);
  assert.deepEqual(summary, { calls: 2, failed: 1, tokensIn: 10, tokensOut: 4, totalMs: 150 });
  assert.equal(
    llmCallLabel({ ...base, status: "ok", durationMs: 1, tokensIn: 1, tokensOut: 1 }),
    "Write reply · big (Azure)",
  );
  assert.equal(formatMs(1500), "1.50 s");
  assert.equal(formatMs(null), "-");
});

test("every outcome the API can send has a status and a label", () => {
  assert.equal(statusFromOutcome("handed_to_person"), "handed_to_person");
  assert.equal(progressStatusLabel("handed_to_person"), "Handed to a person");
  assert.equal(statusFromOutcome("policy_misconfiguration"), "blocked");
  assert.equal(statusFromOutcome("turn_failed"), "failed");
  const handed = step(
    observedSteps(
      card({ status: "handed_to_person", apiReceived: true, outcome: "handed_to_person" }),
    ),
    "Final outcome",
  );
  assert.equal(handed.detail, "Handed to a person");
  assert.equal(handed.state, "done");
});

test("an outcome this build does not know yet is shown by name, never blank", () => {
  const steps = observedSteps(
    card({
      status: "unknown",
      apiReceived: true,
      // A newer API may send an outcome this web build has no label for.
      outcome: "some_new_outcome" as TurnProgressCard["outcome"],
    }),
  );
  assert.equal(step(steps, "Final outcome").detail, "some_new_outcome");
});
