import assert from "node:assert/strict";
import test from "node:test";
import { scoreRetrieval } from "./retrieval-score.js";

const expected = {
  requiredUnits: ["a", "b"],
  forbiddenUnits: ["x"],
  requiredSpans: [{ unit: "a", text: "| Notice | When the notice period ends |" }],
  requiredLinks: [{ from: "a", to: "b" }],
  contextBudgetTokens: 50,
};

test("all five classes are judged from the retrieved units alone", () => {
  const good = scoreRetrieval(expected, [
    { id: "a", text: "| Notice | When the notice period ends |" },
    { id: "b", text: "short" },
  ]);
  assert.deepEqual(good, { passed: true, failures: [] });

  const bad = scoreRetrieval(expected, [
    { id: "a", text: "Notice accounts release money later." },
    { id: "x", text: "y".repeat(400) },
  ]);
  assert.deepEqual(
    bad.failures.map((f) => f.class),
    ["missing", "fragmented", "distractor", "relation_lost", "noise"],
  );
});
