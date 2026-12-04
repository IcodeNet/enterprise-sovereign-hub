import assert from "node:assert/strict";
import test from "node:test";
import {
  missingModels,
  parseModelList,
  readOllamaDigests,
  renderComparison,
  summariseComparison,
  type TrialOutcome,
} from "./model-comparison.js";

const outcome = (
  model: string,
  caseId: string,
  passed: boolean,
  category = passed ? "none" : "ungrounded_number",
): TrialOutcome => ({ model, caseId, trial: 1, passed, category, reply: "" });

test("reads a comma-separated model list, trimmed and without repeats", () => {
  assert.deepEqual(parseModelList(" qwen3.5:latest, mistral:latest,qwen3.5:latest ", "x"), [
    "qwen3.5:latest",
    "mistral:latest",
  ]);
});

test("falls back to the default model when no list is given", () => {
  assert.deepEqual(parseModelList(undefined, "qwen3.5:latest"), ["qwen3.5:latest"]);
  assert.deepEqual(parseModelList(" , ", "qwen3.5:latest"), ["qwen3.5:latest"]);
});

test("summarises each model, and flags cases where the models disagree", () => {
  const summary = summariseComparison(
    ["a", "b"],
    ["joint", "direct"],
    [
      outcome("a", "joint", true),
      outcome("a", "joint", true),
      outcome("a", "direct", true),
      outcome("b", "joint", true),
      outcome("b", "joint", false),
      outcome("b", "direct", true),
    ],
  );
  assert.deepEqual(summary.models, [
    { model: "a", passed: 3, total: 3, categories: { none: 3 } },
    { model: "b", passed: 2, total: 3, categories: { none: 2, ungrounded_number: 1 } },
  ]);
  assert.deepEqual(summary.cases, [
    { caseId: "joint", cells: ["2/2", "1/2"], disagree: true },
    { caseId: "direct", cells: ["1/1", "1/1"], disagree: false },
  ]);
});

test("renders one column per model and marks disagreeing cases", () => {
  const text = renderComparison(
    summariseComparison(
      ["a", "b"],
      ["joint"],
      [outcome("a", "joint", true), outcome("b", "joint", false)],
    ),
  );
  assert.match(text, /case\s+a\s+b/);
  assert.match(text, /joint\s+1\/1\s+0\/1\s+← models disagree/);
  assert.match(text, /total\s+1\/1\s+0\/1/);
});

test("reads short model digests from Ollama's tag list", async () => {
  const fakeFetch = (async (url: string) => {
    assert.equal(url, "http://localhost:11434/api/tags");
    return Response.json({ models: [{ name: "mistral:latest", digest: "6577803aa9a036369e48" }] });
  }) as typeof fetch;
  const digests = await readOllamaDigests("http://localhost:11434/v1", fakeFetch);
  assert.deepEqual(digests, { "mistral:latest": "6577803aa9a0" });
  assert.deepEqual(missingModels(["mistral:latest", "llama3.2:latest"], digests), [
    "llama3.2:latest",
  ]);
});
