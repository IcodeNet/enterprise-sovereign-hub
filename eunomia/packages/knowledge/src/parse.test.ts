import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseDocument } from "./parse.js";

const corpus = (name: string) =>
  readFile(new URL(`../../../clients/tidewell/corpus/${name}.md`, import.meta.url), "utf8");

test("the fictional corpus parses into whole units, each with its breadcrumb and document fields", async () => {
  const personal = parseDocument("personal-savings", await corpus("personal-savings"));
  const business = parseDocument("business-savings", await corpus("business-savings"));
  assert.deepEqual([...personal.problems, ...business.problems], []);
  assert.equal(personal.units.length + business.units.length, 20);

  const notice = personal.units.find((u) => u.question === "How does a notice account work?");
  assert.equal(notice?.id, "personal-savings/withdrawals/how-does-a-notice-account-work");
  assert.equal(
    notice?.breadcrumb,
    "Saving with {{platform}} > Withdrawals > How does a notice account work?",
  );
  assert.equal(notice?.segment, "personal");
  assert.equal(notice?.asOf, "2026-11-04");
  assert.match(notice?.description ?? "", /from one login/);
  // The table stays in its answer, whole: header, separator and every row.
  assert.match(
    notice?.answer ?? "",
    /\| Product type \| When you can withdraw \|\n\| --- \| --- \|\n\| Easy access/,
  );
  assert.match(notice?.answer ?? "", /\| Fixed term \| At maturity \|/);
});

test("repeated sections across documents stay distinct units, told apart by document and segment", async () => {
  const personal = parseDocument("personal-savings", await corpus("personal-savings"));
  const business = parseDocument("business-savings", await corpus("business-savings"));
  const eligibility = [...personal.units, ...business.units].filter(
    (u) => u.section === "Eligibility",
  );
  assert.deepEqual(
    eligibility.map((u) => [u.segment, u.question]),
    [
      ["personal", "Who can open a personal account?"],
      ["personal", "Can I open a joint account?"],
      ["business", "Who can open a business account?"],
      ["business", "Can a sole trader open a business account?"],
    ],
  );
});

test("broken documents are reported, not silently accepted", () => {
  const broken = parseDocument(
    "broken",
    "---\nsegment: personal\n---\n\n# Title\n\n### Orphan question?\n\n### Empty?\n",
  );
  assert.ok(broken.problems.some((p) => /no source/.test(p)));
  assert.ok(broken.problems.some((p) => /no description paragraph/.test(p)));
  assert.ok(broken.problems.some((p) => /"Empty\?" has no answer/.test(p)));
  assert.ok(broken.problems.some((p) => /not under a section/.test(p)));
});
