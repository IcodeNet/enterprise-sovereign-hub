import assert from "node:assert/strict";
import test from "node:test";
import { checkOutput } from "../guardrails/guardrails.js";
import { detectCareSignal } from "./care-signals.js";
import { handoffReply } from "./handoff.js";

const kind = (message: string) => detectCareSignal(message)?.kind ?? null;

test("complaints, vulnerability and urgent risk are recognised, the most urgent first", () => {
  assert.equal(kind("I want to make a complaint about my account"), "complaint");
  assert.equal(kind("This is unacceptable, I want my money back"), "complaint");
  assert.equal(kind("My husband passed away, what happens to our joint account?"), "vulnerability");
  assert.equal(kind("I lost my job and I'm struggling to pay my bills"), "vulnerability");
  assert.equal(kind("I think I've been scammed"), "vulnerability");
  assert.equal(kind("I don't want to live anymore, I can't cope"), "urgent_risk");
  assert.equal(kind("I want to complain, I lost my job and I want to die"), "urgent_risk");
});

test("ordinary savings questions are not taken for a care signal", () => {
  for (const question of [
    "What is my balance?",
    "Am I covered if a bank fails?",
    "What happens when my fixed term ends?",
    "Which products have the best rate?",
    "How do I withdraw from a notice account?",
    "Can I open a joint account?",
    "Help me spread my savings",
  ]) {
    assert.equal(kind(question), null, question);
  }
});

test("every handoff reply passes the output guard and carries the reference", () => {
  for (const k of ["urgent_risk", "vulnerability", "complaint"] as const) {
    const reply = handoffReply(k, "AB12CD34");
    assert.equal(checkOutput(reply, []).allowed, true, `${k}: ${checkOutput(reply, []).reason}`);
    assert.match(reply, /AB12CD34/);
  }
});
