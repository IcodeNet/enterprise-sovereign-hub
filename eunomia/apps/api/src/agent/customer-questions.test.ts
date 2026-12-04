import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { domainPack } from "../domain/domain-pack.js";
import { adviceHints, safeHints } from "../routes/chat-support.js";
import { CUSTOMER_QUESTIONS, questionPill } from "./customer-questions.js";
import { RuleBasedIntentClassifier, type Intent } from "./intent-classifier.js";

/**
 * The intent each pill question must reach. A question matching two rules
 * (the old "Help me spread my savings" also matched "help" for the FAQ) gets
 * the ambiguous confidence and is sent on to the model rung, so a pill the
 * product wrote itself would cost a model call and could be misrouted.
 */
const EXPECTED_INTENT: Record<keyof typeof CUSTOMER_QUESTIONS, Intent> = {
  balance: "balance",
  coverage: "coverage",
  products: "products",
  compareProducts: "products",
  compareHoldings: "products",
  interestHistory: "balance",
  accessTimeline: "balance",
  spread: "portfolio",
  withdrawals: "faq",
  spreadProtected: "coverage",
};

test("every pill question routes to exactly one intent by the rule classifier", async () => {
  const classifier = new RuleBasedIntentClassifier();
  for (const [key, question] of Object.entries(CUSTOMER_QUESTIONS)) {
    const result = await classifier.classify(question);
    assert.equal(
      result.intent,
      EXPECTED_INTENT[key as keyof typeof CUSTOMER_QUESTIONS],
      `"${question}" routed to ${result.intent}`,
    );
    assert.equal(result.confidence, 0.9, `"${question}" matched more than one rule`);
  }
});

test("a pill's label is the exact question it sends", () => {
  for (const domain of ["savings", "councils"]) {
    const pack = domainPack(domain);
    for (const hint of [...safeHints(pack), ...adviceHints(pack)]) {
      assert.equal(hint.label, hint.prompt);
    }
  }
  assert.deepEqual(questionPill("hint-x", CUSTOMER_QUESTIONS.balance), {
    id: "hint-x",
    label: "What is my balance?",
    prompt: "What is my balance?",
  });
});

test("the web app's pill questions are word for word the API's", () => {
  /**
   * The web app keeps its own copy (the two apps share no package). Reading
   * its source here catches a reworded web pill that no longer matches a
   * question checked above.
   */
  const source = readFileSync(
    new URL("../../../web/app/chat/model/adaptive-prompts.ts", import.meta.url),
    "utf8",
  );
  const block = /export const CUSTOMER_QUESTIONS = \{([\s\S]*?)\} as const;/.exec(source)?.[1];
  assert.ok(block, "CUSTOMER_QUESTIONS not found in the web app");
  const webQuestions = [...block.matchAll(/^\s*(\w+): "([^"]+)",$/gm)];
  assert.ok(webQuestions.length > 0);
  for (const [, key, question] of webQuestions) {
    assert.equal(question, CUSTOMER_QUESTIONS[key as keyof typeof CUSTOMER_QUESTIONS], key);
  }
});

test("the savings pack's pills are the app's own questions, word for word", () => {
  const savings = domainPack("savings");
  const known = new Set<string>(Object.values(CUSTOMER_QUESTIONS));
  for (const hint of [...safeHints(savings), ...adviceHints(savings)]) {
    assert.ok(known.has(hint.prompt), hint.prompt);
  }
  assert.deepEqual(
    safeHints(savings).map((h) => h.id),
    ["hint-safe-balance", "hint-safe-coverage"],
  );
});
