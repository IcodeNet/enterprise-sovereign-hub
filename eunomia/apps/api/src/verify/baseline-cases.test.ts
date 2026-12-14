/**
 * The E05 regression suite (issue #6): every known case gets today's verdict
 * from today's checks. A failure here means a check now decides differently;
 * if that is intended, update the case, bump VERIFIER_SET_VERSION and
 * regenerate the baseline report (docs/industrialisation/15-e05-verifier-baseline.md).
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BASELINE_CASES } from "./baseline-cases.js";
import { buildBaselineReport, runCase, serializeReport } from "./verifier-baseline.js";
import { VERIFIER_SET_IDS } from "./verifier-set.js";

const docsUrl = (path: string) =>
  new URL(`../../../../docs/industrialisation/${path}`, import.meta.url);

for (const c of BASELINE_CASES) {
  const label = c.knownFailure ? `${c.id} (known failure ${c.knownFailure})` : c.id;
  test(`${label} ${c.check}: ${c.title}`, async () => {
    const verdict = await runCase(c);
    assert.deepEqual(
      { passed: verdict.passed, category: verdict.category },
      c.expected,
      verdict.reason,
    );
  });
}

test("case ids are unique and every check in the set has passing and refused cases", () => {
  const ids = BASELINE_CASES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const check of VERIFIER_SET_IDS) {
    const mine = BASELINE_CASES.filter((c) => c.check === check);
    assert.ok(
      mine.some((c) => c.expected.passed),
      `${check} has no passing case`,
    );
    assert.ok(
      mine.some((c) => !c.expected.passed),
      `${check} has no refused case`,
    );
  }
});

test("every known failure is described in the baseline document", async () => {
  const doc = await readFile(docsUrl("15-e05-verifier-baseline.md"), "utf8");
  for (const kf of new Set(BASELINE_CASES.flatMap((c) => c.knownFailure ?? []))) {
    assert.match(doc, new RegExp(`\\*\\*${kf}\\b`), `${kf} is not described`);
  }
});

test("the report is the same on every run, and the committed copy is today's", async () => {
  const first = serializeReport(await buildBaselineReport());
  const second = serializeReport(await buildBaselineReport());
  assert.equal(first, second);
  const committed = await readFile(docsUrl("evidence/e05-verifier-baseline.json"), "utf8");
  assert.equal(committed, first, "regenerate: pnpm --filter @eunomia/api verifier:baseline");
});
