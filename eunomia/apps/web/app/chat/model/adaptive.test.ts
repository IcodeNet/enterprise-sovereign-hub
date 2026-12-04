import assert from "node:assert/strict";
import test from "node:test";
import {
  type AdaptiveMemoryState,
  clearPendingApproval,
  initialAdaptiveMemory,
  recordAcceptedFollowUp,
  updateAdaptiveMemoryFromReply,
} from "./adaptive-memory";
import { buildAdaptivePrompts, promptsForThread, withoutAsked } from "./adaptive-prompts";

function memory(overrides: Partial<AdaptiveMemoryState> = {}): AdaptiveMemoryState {
  return { ...initialAdaptiveMemory("demo-customer-001"), ...overrides };
}

test("with no history the prompts are the three cold-start defaults", () => {
  const ids = buildAdaptivePrompts(memory()).map((p) => p.id);
  assert.deepEqual(ids, [
    "adaptive-cold-balance",
    "adaptive-cold-coverage",
    "adaptive-cold-products",
  ]);
});

test("an empty thread shows the starters even when memory has open signals", () => {
  const state = memory({ hasOpenChallenge: true, hasPendingApproval: true });
  const ids = promptsForThread(state, true).map((p) => p.id);
  assert.deepEqual(ids, [
    "adaptive-cold-balance",
    "adaptive-cold-coverage",
    "adaptive-cold-products",
  ]);
  assert.equal(promptsForThread(state, false)[0]?.id, "adaptive-pending-approval");
});

test("prompts with the same text are shown once", () => {
  const prompts = buildAdaptivePrompts(
    memory({ hasOpenChallenge: true, lastSuccessfulTool: "getAccountDetails" }),
  );
  const texts = prompts.map((p) => p.prompt);
  assert.equal(new Set(texts).size, texts.length);
  assert.equal(prompts[0]?.id, "adaptive-open-challenge");
});

test("at most four prompts are returned", () => {
  const prompts = buildAdaptivePrompts(
    memory({
      hasPendingApproval: true,
      hasOpenChallenge: true,
      lastSuccessfulTool: "getFscsCoverage",
      recentIntents: ["portfolio", "faq"],
      acceptedFollowUps: ["Tell me more"],
    }),
  );
  assert.ok(prompts.length <= 4);
});

test("every pill's label is the exact question it sends", () => {
  const prompts = [
    ...buildAdaptivePrompts(memory()),
    ...buildAdaptivePrompts(
      memory({
        hasPendingApproval: true,
        hasOpenChallenge: true,
        lastSuccessfulTool: "getAvailableProducts",
        recentIntents: ["portfolio", "faq"],
        acceptedFollowUps: ["Tell me more"],
      }),
    ),
  ];
  for (const prompt of prompts) assert.equal(prompt.label, prompt.prompt);
});

test("an accepted follow-up produces the repeat pill", () => {
  const next = recordAcceptedFollowUp(memory(), "Show available savings products");
  const repeat = buildAdaptivePrompts(next).find((p) => p.id === "adaptive-repeat-last-follow-up");
  assert.equal(repeat?.prompt, "Show available savings products");
});

test("accepted follow-ups are kept newest first, without repeats, up to three", () => {
  let state = memory();
  for (const prompt of ["a", "b", "c", "a", "d"]) {
    state = recordAcceptedFollowUp(state, prompt);
  }
  assert.deepEqual(state.acceptedFollowUps, ["d", "a", "c"]);
});

test("a served reply records the intent and the tool that answered", () => {
  const next = updateAdaptiveMemoryFromReply(memory(), {
    intent: "balance",
    toolCalled: "getAccountDetails",
    outcome: "reply_served",
  });
  assert.deepEqual(next.recentIntents, ["balance"]);
  assert.equal(next.lastSuccessfulTool, "getAccountDetails");
});

test("a blocked reply does not count its tool as successful", () => {
  const next = updateAdaptiveMemoryFromReply(memory({ lastSuccessfulTool: "getFscsCoverage" }), {
    intent: "balance",
    toolCalled: "getAccountDetails",
    outcome: "output_blocked",
  });
  assert.equal(next.lastSuccessfulTool, "getFscsCoverage");
});

test("a reply without an outcome counts as served unless policy denied it", () => {
  const allowed = updateAdaptiveMemoryFromReply(memory(), {
    toolCalled: "getAvailableProducts",
    policy: { decision: "allow" },
  });
  assert.equal(allowed.lastSuccessfulTool, "getAvailableProducts");

  const denied = updateAdaptiveMemoryFromReply(memory(), {
    toolCalled: "getAvailableProducts",
    policy: { decision: "deny" },
  });
  assert.equal(denied.lastSuccessfulTool, null);
});

test("a pending approval is remembered, and cleared only for the same id", () => {
  const pending = updateAdaptiveMemoryFromReply(memory(), {
    approvalId: "ap-1",
    approvalStatus: "pending",
  });
  assert.equal(pending.pendingApprovalId, "ap-1");
  assert.equal(pending.hasPendingApproval, true);

  assert.equal(clearPendingApproval(pending, "other").pendingApprovalId, "ap-1");
  const cleared = clearPendingApproval(pending, "ap-1");
  assert.equal(cleared.pendingApprovalId, null);
  assert.equal(cleared.hasPendingApproval, false);
});

test("a pending status with no approval id clears any pending approval", () => {
  const next = updateAdaptiveMemoryFromReply(
    memory({ pendingApprovalId: "ap-1", hasPendingApproval: true }),
    { approvalStatus: "pending" },
  );
  assert.equal(next.pendingApprovalId, null);
  assert.equal(next.hasPendingApproval, false);
});

test("a question already asked in this thread is never offered again (owner report 2026-11-04)", () => {
  // The screenshot: products listed, then the comparison pill clicked; the composer offered it again.
  const state = memory({
    lastSuccessfulTool: "getAvailableProducts",
    acceptedFollowUps: ["How do these products compare?"],
  });
  const asked = ["What savings products are available?", "How do these products compare?"];
  assert.ok(
    buildAdaptivePrompts(state).some((p) => p.prompt === asked[1]),
    "the bug, without the thread",
  );
  const prompts = promptsForThread(state, false, asked).map((p) => p.prompt);
  assert.deepEqual(prompts, ["What is my balance?", "Am I covered if a bank fails?"]);
});

test("asked questions match whatever the case, spacing or end punctuation", () => {
  const hints = [{ id: "h", label: "x", prompt: "How do these products compare?" }];
  assert.deepEqual(withoutAsked(hints, ["  how do these products  COMPARE "]), []);
  assert.equal(withoutAsked(hints, ["How do these products work?"]).length, 1);
});

test("when every starter has been asked too, no pill is offered rather than a repeat", () => {
  const asked = [
    "What is my balance?",
    "Am I covered if a bank fails?",
    "What savings products are available?",
    "How do these products compare?",
  ];
  const state = memory({ lastSuccessfulTool: "getAvailableProducts", acceptedFollowUps: asked });
  assert.deepEqual(promptsForThread(state, false, asked), []);
});
