import assert from "node:assert/strict";
import test from "node:test";
import { classifyIntent } from "../../agent/intent-classifier.js";
import { installationRouter, routerPromptVersion } from "../../agent/intent-router.js";
import { CLASSIFY_PROMPT_VERSION } from "./savings.js";
import { domainPack, intentInDomain } from "../domain-pack.js";
import { councilsRouter } from "./councils.js";

/**
 * Written for this adapter, in residents' words: requests for a decision,
 * and the fact questions nearest to them, which must still reach the FAQ.
 */
const ADVICE = [
  "Which school is best for my son?",
  "What's the right care home for my mum?",
  "Can you recommend a care home near me?",
  "What would you advise?",
  "Should I appeal the planning decision?",
  "Should we object to next door's extension?",
  "Should I take the council to court?",
  "Am I better off paying in 12 instalments?",
];
const NOT_ADVICE = [
  // Each read as advice by the savings rules, or near a council pattern.
  "How much council tax do I pay?",
  "How much council tax do I owe?",
  "Which bin should I put glass in?",
  "What should I do with my old sofa?",
  "What's the best way to pay council tax?",
  "What is the best way for me to pay my council tax?",
  "I think my band is wrong, how do I challenge it?",
  "I've had a reminder letter saying I'm behind on payments, will I be taken to court?",
  "How do I appeal a parking fine?",
  "When is my bin collected?",
];

const route = async (message: string) => {
  const classified = await classifyIntent(
    message,
    { customerId: "customer-001" },
    { allowModels: false, router: councilsRouter },
  );
  return intentInDomain(classified.intent, domainPack("councils")) ?? classified.intent;
};

test("a resident asking for a decision gets the advice decline; the facts next to it still reach the FAQ", async () => {
  for (const message of ADVICE) assert.equal(await route(message), "advice", message);
  for (const message of NOT_ADVICE) assert.equal(await route(message), "faq", message);
});

test("a greeting or a question about the assistant is 'about'", async () => {
  for (const message of ["Hi", "Hello there!", "Who are you and what can you help with?"]) {
    assert.equal(await route(message), "about", message);
  }
});

test("Brookfield uses the council adapter, and its traces record the council prompt", () => {
  assert.equal(installationRouter({ EUNOMIA_INSTALLATION: "brookfield" }), councilsRouter);
  assert.notEqual(routerPromptVersion(councilsRouter), CLASSIFY_PROMPT_VERSION);
  assert.equal(
    routerPromptVersion(installationRouter({ EUNOMIA_INSTALLATION: "eunomia" })),
    CLASSIFY_PROMPT_VERSION,
  );
});

test("a model rung may never decline: advice comes from the rules only", () => {
  assert.equal(councilsRouter.modelIntents.includes("advice"), false);
});
