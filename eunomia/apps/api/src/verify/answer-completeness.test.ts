import assert from "node:assert/strict";
import test from "node:test";
import { answerCompleteness, askedValue } from "./answer-completeness.js";

test("the kind of value a question asks for", () => {
  assert.equal(askedValue("What's the FSCS limit?"), "amount");
  assert.equal(askedValue("How much notice do I need to give?"), "duration");
  assert.equal(askedValue("When does the notice period start?"), "date");
  assert.equal(askedValue("What rate am I getting on my fixed term?"), "rate");
  // "When" as a conjunction asks what happens, not a date (measured on the platform FAQ rows).
  assert.equal(askedValue("What happens to interest when a deposit matures?"), null);
  assert.equal(askedValue("What is the FSCS?"), null);
});

test("the owner's screenshot: a true, grounded reply that names no figure is partially answered", () => {
  const verdict = answerCompleteness("What's the FSCS limit?", {
    reply: "Eligible deposits are protected up to a scheme limit per banking group, per customer.",
    toolResult: {
      rows: [
        {
          label: "What is depositor protection?",
          value:
            "Eligible deposits are protected up to a scheme limit per banking group, per customer.",
        },
      ],
    },
  });
  assert.deepEqual([verdict.passed, verdict.category], [false, "value_missing"]);
});

test("a duration in words counts: 'the same working day' answers 'how long?'", () => {
  const verdict = answerCompleteness("How long does it take to open an account?", {
    reply: "Most accounts open the same working day.",
  });
  assert.equal(verdict.passed, true);
});

test("a value on the card counts, and a question for no value passes", () => {
  const limit = answerCompleteness("What's the FSCS limit?", {
    reply: "Here is the protection limit.",
    toolResult: { rows: [{ label: "FSCS limit", value: "£120,000.00 per person, per bank" }] },
  });
  assert.equal(limit.passed, true);
  assert.equal(answerCompleteness("What is the FSCS?", { reply: "A scheme." }).passed, true);
});
