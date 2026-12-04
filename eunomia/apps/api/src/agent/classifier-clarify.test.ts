import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { CUSTOMER_QUESTIONS } from "./customer-questions.js";
import { RuleBasedIntentClassifier } from "./intent-classifier.js";

const rule = new RuleBasedIntentClassifier();

test("two lookups at once are an either/or: no guess, the candidates are kept", async () => {
  const both = await rule.classify("what's my balance and am I covered?");
  assert.equal(both.intent, "unknown");
  assert.deepEqual(both.candidates, ["coverage", "balance"]);
});

test("an action with its object is not a guess: the action stands, at ambiguous confidence", async () => {
  const simulate = await rule.classify("Please simulate my portfolio");
  assert.equal(simulate.intent, "simulation");
  assert.equal(simulate.confidence, 0.5);
  // "help" is filler: it never makes a second candidate.
  assert.equal((await rule.classify("Help me spread my savings")).intent, "portfolio");
  assert.equal((await rule.classify("What can you help with?")).intent, "about");
});

test("'balanced' (a risk profile) is not a balance question", async () => {
  const consent = await rule.classify("Spread my savings (balanced, ISA excluded)");
  assert.equal(consent.intent, "portfolio");
  assert.equal((await rule.classify("show my balances")).intent, "balance");
});

test("saved fix (M5): a bare keyword is weak; a general FSCS question goes to the FAQ, the limit's value to the protection rule", async () => {
  assert.equal((await rule.classify("fscs")).confidence, 0.6);
  const general = await rule.classify("what is the fscs?");
  assert.equal(general.intent, "faq");
  assert.ok((general.confidence ?? 1) < 0.8);
  // The FAQ passage names no figure (owner review 2026-11-06): the limit comes from the rule, with its date.
  for (const asked of [
    "no i meant what is the fscs limits set by the government?",
    "What's the FSCS limit?",
    "How much does the FSCS protect?",
  ]) {
    assert.equal((await rule.classify(asked)).intent, "coverage", asked);
  }
  assert.equal((await rule.classify("am i covered by fscs")).intent, "coverage");
  assert.equal((await rule.classify("what is my fscs coverage")).intent, "coverage");
});

test("offline, an either/or question gets a clarifying question with one pill per meaning, no tool", async () => {
  process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
  try {
    await withTempDir("eunomia-clarify-", async (dir) => {
      const app = buildApp({
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "what's my balance and am I covered?" },
        });
        const body = response.json() as {
          reply: string;
          toolCalled: string | null;
          hints: Array<{ prompt: string }>;
        };
        assert.match(body.reply, /Which did you mean\?/);
        assert.equal(body.toolCalled, null);
        assert.deepEqual(
          body.hints.map((h) => h.prompt),
          [CUSTOMER_QUESTIONS.coverage, CUSTOMER_QUESTIONS.balance],
        );
      } finally {
        await app.close();
      }
    });
  } finally {
    delete process.env.EUNOMIA_PRIMARY_CLASSIFIER;
  }
});

test("'What have I got?' is a balance question (roadmap 18); 'Who are you?' is about the assistant", async () => {
  for (const question of [
    "What have I got?",
    "what've I got",
    "What do I have?",
    "what do I hold with you?",
  ]) {
    const result = await rule.classify(question);
    assert.equal(result.intent, "balance", question);
    assert.equal(result.confidence, 0.9, question);
  }
  assert.equal((await rule.classify("Who are you?")).intent, "about");
});
