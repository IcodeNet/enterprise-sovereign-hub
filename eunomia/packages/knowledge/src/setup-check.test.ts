import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkBundle, MAX_UNIT_CHARS } from "./setup-check.js";

const root = new URL("../../../clients/tidewell/", import.meta.url);
async function tidewell() {
  const instance = JSON.parse(await readFile(new URL("instance.json", root), "utf8")) as {
    placeholders: Record<string, string>;
  };
  const documents = await Promise.all(
    ["personal-savings", "business-savings"].map(async (id) => ({
      id,
      text: await readFile(new URL(`corpus/${id}.md`, root), "utf8"),
    })),
  );
  return { placeholders: instance.placeholders, documents };
}

const doc = (body: string) =>
  `---\nsegment: personal\nsource: test\nasOf: 2026-11-04\n---\n\n# Title\n\nA description.\n\n${body}`;

test("the fictional client passes, with the hub term and nothing else to review", async () => {
  const report = checkBundle({ ...(await tidewell()), terms: ["holding account"] });
  assert.deepEqual(report.errors, []);
  assert.equal(report.passed, true);
  assert.equal(report.units.length, 20);
  assert.deepEqual(report.warnings, [
    'hub term "holding account" appears in 3 units: follow it only when asked about',
  ]);
});

test("fails closed: an undefined placeholder, an oversized unit, a link to nothing", () => {
  const report = checkBundle({
    placeholders: {},
    documents: [
      {
        id: "a",
        text: doc(
          `## Area\n\n### Q one?\n\nUses {{unknown}}.\n\n### Q two?\n\n${"x".repeat(MAX_UNIT_CHARS)}\n`,
        ),
      },
    ],
    links: [{ from: "a/area/q-one", to: "a/area/missing", type: "depends_on" }],
  });
  assert.equal(report.passed, false);
  assert.ok(report.errors.some((e) => /placeholder \{\{unknown\}\} is not defined/.test(e)));
  assert.ok(report.errors.some((e) => /over the 1500 limit/.test(e)));
  assert.ok(report.errors.some((e) => /no unit a\/area\/missing/.test(e)));
});

test("the same question with different answers for one customer type blocks until resolved", () => {
  const documents = [
    { id: "a", text: doc("## Area\n\n### How long do withdrawals take?\n\nSame day.\n") },
    { id: "b", text: doc("## Area\n\n### How long do withdrawals take?\n\nUp to three days.\n") },
  ];
  const blocked = checkBundle({ placeholders: {}, documents });
  assert.ok(blocked.errors.some((e) => /unresolved conflict/.test(e)));
  const resolved = checkBundle({
    placeholders: {},
    documents,
    links: [
      {
        from: "a/area/how-long-do-withdrawals-take",
        to: "b/area/how-long-do-withdrawals-take",
        type: "conflicts_with",
        resolved: true,
      },
    ],
  });
  assert.equal(resolved.passed, true);
});

test("fails closed: an empty corpus, or a document with nothing readable in it", () => {
  const empty = checkBundle({ placeholders: {}, documents: [] });
  assert.equal(empty.passed, false);
  assert.match(empty.errors.join("; "), /no units/);
  const unreadable = checkBundle({
    placeholders: {},
    documents: [
      {
        id: "notes",
        text: "---\nsegment: resident\nsource: notes\nasOf: 2026-11-13\n---\n# Notes\n\nA description, and no questions and answers under it.\n",
      },
    ],
  });
  assert.equal(unreadable.passed, false);
  assert.match(unreadable.errors.join("; "), /notes: no question-and-answer units/);
});
