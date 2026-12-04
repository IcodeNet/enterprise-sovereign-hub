import assert from "node:assert/strict";
import test from "node:test";
import { kindOf, runCoverage, summariseCoverage } from "./question-coverage.js";

test("each turn is counted by what the customer got", () => {
  assert.equal(kindOf(200, "reply_served", "balance"), "answered");
  assert.equal(kindOf(200, "policy_denied", "unknown"), "not_understood");
  assert.equal(kindOf(200, "policy_denied", "advice"), "declined");
  assert.equal(kindOf(200, "input_blocked", "unknown"), "blocked");
  assert.equal(kindOf(200, "handed_to_person", "unknown"), "handed_to_person");
  assert.equal(kindOf(200, "reply_served", "portfolio", true), "waits_for_consent_or_review");
  assert.equal(kindOf(200, "approval_checkpoint", "portfolio"), "waits_for_consent_or_review");
  assert.equal(kindOf(503, "http_503", "none"), "failed");
});

test("a series plays as one conversation, through the real app, and is summarised per set", async () => {
  const results = await runCoverage([
    {
      source: "example.jsonl",
      folder: "/fictional",
      skipped: 0,
      scenarios: [
        { id: "series", turns: ["What is my balance?", "Am I covered if a bank fails?"] },
        { id: "unknown", turns: ["Tell me a joke about {{platform}}"] },
      ],
    },
  ]);
  assert.deepEqual(
    results.map((r) => [r.scenarioId, r.turn, r.kind]),
    [
      ["series", 1, "answered"],
      ["series", 2, "answered"],
      ["unknown", 1, "not_understood"],
    ],
  );
  assert.equal(results[2]?.question, "Tell me a joke about Tidewell");
  const [set, all] = summariseCoverage(results);
  assert.equal(set?.source, "example.jsonl");
  assert.deepEqual(
    [all?.source, all?.turns, all?.kinds.answered, all?.kinds.not_understood],
    ["all", 3, 2, 1],
  );
});
