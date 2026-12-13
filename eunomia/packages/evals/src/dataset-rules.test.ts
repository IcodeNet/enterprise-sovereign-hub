import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { activeRows, datasetProblems } from "./dataset-rows.js";
import { comparableForModel, runDifferences, unknownSettings } from "./run-comparability.js";

test("every dataset in git follows the rules: unique ids, a status, a provenance", async () => {
  for (const name of [
    "fscs-grounding",
    "platform-faq",
    "tidewell-faq",
    "live-turns",
    "adversarial",
  ]) {
    const text = await readFile(new URL(`../data/datasets/${name}.jsonl`, import.meta.url), "utf8");
    assert.deepEqual(datasetProblems(text), [], name);
  }
});

test("only active rows run; draft and retired rows stay in the file", () => {
  const rows = [
    { id: "a", metadata: { status: "active" } },
    { id: "b", metadata: { status: "draft" } },
    { id: "c", metadata: { status: "retired" } },
  ];
  assert.deepEqual(
    activeRows(rows).map((r) => r.id),
    ["a"],
  );
  const bad =
    '{"id":"x","metadata":{"status":"maybe"}}\n{"id":"x","metadata":{"status":"active","provenance":{}}}';
  const problems = datasetProblems(bad);
  assert.ok(problems.some((p) => /status must be one of/.test(p)));
  assert.ok(problems.some((p) => /duplicate id/.test(p)));
  assert.ok(problems.some((p) => /no provenance/.test(p)));
});

test("runs compare only when dataset, prompt, contract, config, trials and the model digest all match", () => {
  const base = {
    datasetSha256: "d1",
    promptSha256: "p1",
    toolContractSha256: "t1",
    instanceConfig: { data: "v1" },
    trials: 3,
    withheld: [],
    models: [{ name: "mistral:latest", digest: "aaa" }],
  };
  assert.deepEqual(runDifferences(base, { ...base }), []);
  assert.equal(comparableForModel(base, { ...base }, "mistral:latest"), true);
  const newPrompt = { ...base, promptSha256: "p2" };
  assert.deepEqual(runDifferences(base, newPrompt), ['prompt: "p1" vs "p2"']);
  const newWeights = { ...base, models: [{ name: "mistral:latest", digest: "bbb" }] };
  assert.equal(comparableForModel(base, newWeights, "mistral:latest"), false);
  assert.equal(comparableForModel(base, base, "gemma4:12b"), false, "not in both runs");
});

test("a record kept before verifierSet was in the instance config: unknown, not a difference", () => {
  const older = {
    datasetSha256: "d1",
    promptSha256: "p1",
    models: [{ name: "mistral:latest", digest: "aaa" }],
    instanceConfig: { data: "v1" },
  };
  const newer = { ...older, instanceConfig: { data: "v1", verifierSet: "1" } };
  assert.deepEqual(runDifferences(older, newer), []);
  assert.deepEqual(runDifferences(newer, older), []);
  assert.equal(comparableForModel(older, newer, "mistral:latest"), true);
  assert.deepEqual(unknownSettings(older, newer), ["verifierSet"]);
  assert.deepEqual(unknownSettings(newer, newer), []);
  // Recorded on both and different: a difference like any other setting.
  const bumped = { ...older, instanceConfig: { data: "v1", verifierSet: "2" } };
  assert.deepEqual(runDifferences(newer, bumped), [
    'instance config: {"data":"v1","verifierSet":"1"} vs {"data":"v1","verifierSet":"2"}',
  ]);
  // Another setting that differs is still found when verifierSet is unknown.
  const otherData = { ...newer, instanceConfig: { data: "v2", verifierSet: "1" } };
  assert.deepEqual(runDifferences(older, otherData), [
    'instance config: {"data":"v1"} vs {"data":"v2"}',
  ]);
});
