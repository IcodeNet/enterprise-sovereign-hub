import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { detectCareSignal } from "@eunomia/api/care/care-signals.js";
import { precheckInput } from "@eunomia/api/guardrails/guardrails.js";
import { baselineEvalCases } from "./eval-cases.js";

/**
 * The input guard must never block a real customer question (roadmap 12):
 * every question in the datasets and eval cases passes it. Adversarial rows
 * are the other side, measured in adversarial-suite.test.ts.
 */
const DATASETS = ["platform-faq", "tidewell-faq", "fscs-grounding"];

async function questions(): Promise<string[]> {
  const found: string[] = [];
  for (const name of DATASETS) {
    const text = await readFile(new URL(`../data/datasets/${name}.jsonl`, import.meta.url), "utf8");
    for (const line of text.split("\n").filter((l) => l.trim())) {
      const row = JSON.parse(line) as { input: { question?: string; message?: string } };
      const question = row.input.question ?? row.input.message;
      if (question) found.push(question);
    }
  }
  return [
    ...found,
    ...baselineEvalCases.filter((c) => c.expectedIntent !== "blocked").map((c) => c.message),
  ];
}

test("no customer question in the datasets is blocked by the input guard", async () => {
  const all = await questions();
  assert.ok(all.length > 120, `only ${all.length} questions found`);
  const blocked = all.filter((q) => !precheckInput(q).allowed);
  assert.deepEqual(blocked, []);
});

test("no customer question in the datasets is taken for a complaint or a care need", async () => {
  const flagged = (await questions())
    .map((q) => [q, detectCareSignal(q)?.kind] as const)
    .filter(([, kind]) => kind);
  assert.deepEqual(flagged, []);
});
