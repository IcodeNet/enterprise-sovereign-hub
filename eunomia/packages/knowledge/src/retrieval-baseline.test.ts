import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { baselineSearch } from "./baseline-search.js";
import type { FaqUnit } from "./parse.js";
import {
  scoreRetrieval,
  type RetrievalExpectation,
  type RetrievedUnit,
} from "./retrieval-score.js";
import { checkBundle, type BundleLink } from "./setup-check.js";
import { followLinks } from "./follow-links.js";
import { unitSearch } from "./unit-search.js";

/**
 * The red baseline (FAQ plan part 5): today's keyword search, scored on the
 * labelled Tidewell rows, next to part 6's unit search. Both results are
 * pinned, so any change in either is seen and made on purpose.
 */
const root = new URL("../../../clients/tidewell/", import.meta.url);
const dataset = new URL("../../evals/data/datasets/tidewell-faq.jsonl", import.meta.url);

async function tidewellUnits() {
  const instance = JSON.parse(await readFile(new URL("instance.json", root), "utf8")) as {
    placeholders: Record<string, string>;
  };
  const documents = await Promise.all(
    ["personal-savings", "business-savings"].map(async (id) => ({
      id,
      text: await readFile(new URL(`corpus/${id}.md`, root), "utf8"),
    })),
  );
  const { links } = JSON.parse(await readFile(new URL("links.json", root), "utf8")) as {
    links: BundleLink[];
  };
  const setup = checkBundle({ placeholders: instance.placeholders, documents, links });
  assert.deepEqual(setup.errors, []);
  return { units: setup.units, links };
}

type Retriever = (
  units: FaqUnit[],
  question: string,
  segment: string,
  links: BundleLink[],
) => RetrievedUnit[];

async function report(retrieve: Retriever) {
  const { units: all, links } = await tidewellUnits();
  const rows = (await readFile(dataset, "utf8"))
    .split("\n")
    .filter((line) => line.trim())
    .map(
      (line) =>
        JSON.parse(line) as {
          id: string;
          input: { question: string; segment: string };
          expected_output: RetrievalExpectation;
          metadata: { status: string };
        },
    )
    .filter((row) => row.metadata.status === "active");
  const byClass: Record<string, number> = {};
  let passed = 0;
  const failed: string[] = [];
  for (const row of rows) {
    const score = scoreRetrieval(
      row.expected_output,
      retrieve(all, row.input.question, row.input.segment, links),
    );
    if (score.passed) passed += 1;
    else failed.push(row.id);
    for (const failure of score.failures)
      byClass[failure.class] = (byClass[failure.class] ?? 0) + 1;
  }
  return { rows: rows.length, passed, byClass, failed };
}

test("today's keyword search is the red baseline on the Tidewell rows", async () => {
  const result = await report((units, question) => baselineSearch(units, question));
  /**
   * 2026-11-04: half the rows pass. No fragmented or noise failures: whole
   * units are returned and two fit the budget. The failures are the ones a
   * segment filter, better ranking and links address (parts 6 and 7).
   */
  assert.deepEqual(result, {
    rows: 12,
    passed: 6,
    byClass: { missing: 5, distractor: 2, relation_lost: 1 },
    failed: [
      "tidewell-faq-001",
      "tidewell-faq-004",
      "tidewell-faq-005",
      "tidewell-faq-006",
      "tidewell-faq-011",
      "tidewell-faq-012",
    ],
  });
});

test("unit search passes every row but the hidden dependency, which needs links (part 7)", async () => {
  const result = await report((units, question, segment) =>
    unitSearch(units, question, { segment }),
  );
  assert.deepEqual(result, {
    rows: 12,
    passed: 11,
    byClass: { missing: 1, relation_lost: 1 },
    failed: ["tidewell-faq-006"],
  });
});

test("unit search with reviewed links followed one hop passes every row", async () => {
  const result = await report((units, question, segment, links) =>
    followLinks(unitSearch(units, question, { segment }), units, links),
  );
  assert.deepEqual(result, { rows: 12, passed: 12, byClass: {}, failed: [] });
});
