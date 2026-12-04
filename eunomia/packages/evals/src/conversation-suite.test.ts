import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadConversationRows, runConversationSuite } from "./conversation-suite.js";
import { datasetProblems } from "./dataset-rows.js";

test("the conversations dataset follows the dataset rules", async () => {
  const text = await readFile(
    new URL("../data/datasets/conversations.jsonl", import.meta.url),
    "utf8",
  );
  assert.deepEqual(datasetProblems(text), []);
});

/**
 * 2026-11-06, roadmap 11c, offline. First run: 4 of 6 conversations passed;
 * "and before?" after the limit and "no, I meant the notice account" after
 * a fixed term were not understood alone. A short follow-up after a lookup
 * now continues that lookup: 6 of 6. Five more rows (a bank or a kind named
 * in a follow-up, a change of topic, a correction): 10 of 11; the
 * correction "sorry, I meant Harborview" lost the comparison of the
 * customer's own rates and got the product list. A follow-up now keeps the
 * kind of answer it continues: 11 of 11. Pinned: a follow-up that loses its
 * context again is a regression.
 */
test("offline, every conversation keeps its context turn to turn", async () => {
  const results = await runConversationSuite(await loadConversationRows());
  assert.deepEqual(
    results
      .filter((r) => !r.passed)
      .map((r) => `${r.id}: ${r.turns.flatMap((t) => t.problems).join("; ")}`),
    [],
  );
  assert.equal(results.length, 11);
});
