import assert from "node:assert/strict";
import test from "node:test";
import { datasetProblems } from "./dataset-rows.js";
import { readFile } from "node:fs/promises";
import { liveRowProblems, liveTurnRow } from "./live-turn-row.js";

const turn = {
  turnNumber: 2,
  at: "2026-11-04T10:00:00.000Z",
  traceId: "0f1e2d3c-4b5a-4968-8776-655443322110",
  userMessage: "Is my money safe? Email me at alex@example.com",
  reply: "You are protected up to £85,000.",
  intent: "coverage",
  toolCalled: "getFscsCoverage",
};

test("a wrong live turn becomes a masked draft row that follows the dataset rules", () => {
  const row = liveTurnRow({
    turn,
    customerId: "customer-001",
    verdict: "wrong_figure",
    note: "Quoted the old limit",
    reviewer: "reviewer-a",
  });
  assert.equal(row.id, "live-0f1e2d3c");
  assert.equal(row.metadata.status, "draft");
  assert.equal(row.metadata.provenance.traceId, turn.traceId);
  assert.doesNotMatch(row.input.message, /alex@example\.com/);
  assert.equal(row.expected_output.rejectedReply, turn.reply);
  assert.deepEqual(row.expected_output.mustContain, []);
  assert.deepEqual(datasetProblems(JSON.stringify(row)), []);
});

test("a live row goes active only with something to check", async () => {
  const draft = liveTurnRow({
    turn,
    customerId: "c",
    verdict: "unclear",
    note: "n",
    reviewer: "r",
  });
  const active = { ...draft, metadata: { ...draft.metadata, status: "active" } };
  assert.deepEqual(liveRowProblems(JSON.stringify(draft)), []);
  assert.deepEqual(liveRowProblems(JSON.stringify(active)), [
    "live-0f1e2d3c: active with an empty mustContain",
  ]);
  const inGit = await readFile(
    new URL("../data/datasets/live-turns.jsonl", import.meta.url),
    "utf8",
  );
  assert.deepEqual(liveRowProblems(inGit), []);
});
