import assert from "node:assert/strict";
import test from "node:test";
import type { ScoredSetResult } from "./experiments.js";
import { compareScored, mcnemarExact, verdictLine } from "./scorecard.js";

const run = (
  rows: Array<[string, "dev" | "held-out" | "regression", boolean]>,
  versions: { scorer?: string; dataset?: string } = {},
): ScoredSetResult => ({
  file: "record-turns.jsonl",
  scorer: "record-turns",
  scorerVersion: versions.scorer ?? "record-turns@1",
  datasetVersion: versions.dataset ?? "aaaaaaaaaaaa",
  playedAt: "2026-11-18T10:00:00.000Z",
  rows: rows.map(([id, split, passed]) => ({ id, split, passed })),
  signInRefused: [],
});

test("the exact paired test: only flips count, and a few one-way flips are not yet evidence", () => {
  assert.equal(mcnemarExact(0, 0), null);
  assert.equal(mcnemarExact(4, 0), 0.125);
  assert.equal(mcnemarExact(6, 0), 0.03125);
  assert.equal(mcnemarExact(3, 3), 1);
  assert.ok(Math.abs(mcnemarExact(9, 1)! - 0.021484375) < 1e-12);
});

test("rows are matched by id: fixed, broken, still failing, new and removed counted per split", () => {
  const before = run([
    ["d1", "dev", false],
    ["d2", "dev", true],
    ["d3", "dev", false],
    ["gone", "dev", true],
    ["h1", "held-out", false],
    ["r1", "regression", true],
  ]);
  const after = run(
    [
      ["d1", "dev", true],
      ["d2", "dev", false],
      ["d3", "dev", false],
      ["added", "dev", false],
      ["h1", "held-out", true],
      ["r1", "regression", true],
    ],
    { dataset: "bbbbbbbbbbbb" },
  );
  const c = compareScored(before, after);
  assert.deepEqual(c.splits.dev.outcomes, {
    fixed: 1,
    broken: 1,
    "still-failing": 1,
    "still-passing": 0,
    new: 1,
    removed: 1,
  });
  assert.deepEqual(
    [c.splits.dev.shared, c.splits.dev.passedBefore, c.splits.dev.passedAfter],
    [3, 1, 1],
  );
  assert.equal(c.rows[0]?.outcome, "broken", "broken rows first");
  assert.ok(!c.rows.some((r) => r.id === "h1"), "held-out rows are never named");
  assert.deepEqual(c.datasetVersion, { before: "aaaaaaaaaaaa", after: "bbbbbbbbbbbb" });
});

test("the verdict: a broken regression row blocks; a scorer change is refused; held-out decides", () => {
  const base: Array<[string, "dev" | "held-out" | "regression", boolean]> = [
    ["r1", "regression", true],
    ...Array.from(
      { length: 8 },
      (_, i) => [`h${i}`, "held-out", false] as [string, "held-out", boolean],
    ),
  ];
  const fixedHeld = (n: number) =>
    base.map(([id, split, passed]) =>
      split === "held-out" && Number(id.slice(1)) < n
        ? ([id, split, true] as const)
        : ([id, split, passed] as const),
    ) as Array<[string, "dev" | "held-out" | "regression", boolean]>;

  assert.equal(
    compareScored(run(base), run(base, { scorer: "record-turns@2" })).verdict.kind,
    "not-comparable",
  );
  const broke = fixedHeld(8).map(([id, split, passed]) =>
    id === "r1" ? ([id, split, false] as const) : ([id, split, passed] as const),
  ) as Array<[string, "dev" | "held-out" | "regression", boolean]>;
  assert.deepEqual(compareScored(run(base), run(broke)).verdict, {
    kind: "regression-broken",
    rows: ["r1"],
  });
  assert.equal(compareScored(run(base), run(base)).verdict.kind, "no-change");

  const four = compareScored(run(base), run(fixedHeld(4)));
  assert.deepEqual(four.verdict, { kind: "improved", fixed: 4, pValue: 0.125, strong: false });
  assert.equal(
    verdictLine(four),
    "Held-out 0 → 4 of 8 (4 fixed, 0 broken, exact p = 0.13: too few flips to rule out chance).",
  );
  const six = compareScored(run(base), run(fixedHeld(6)));
  assert.deepEqual(six.verdict, { kind: "improved", fixed: 6, pValue: 0.03125, strong: true });

  const outage = run(fixedHeld(0));
  outage.rows[1] = { ...outage.rows[1]!, unreachable: true };
  const cut = compareScored(run(base), outage);
  assert.equal(cut.verdict.kind, "not-comparable");
  assert.equal(
    verdictLine(cut),
    "Not comparable: 1 row in this run could not reach the platform's system: a connection fault, not an answer.",
  );

  const devOnly = run([["d1", "dev", false]]);
  assert.equal(
    compareScored(devOnly, run([["d1", "dev", true]])).verdict.kind,
    "no-held-out",
    "a dev-only win is not claimed",
  );
});

test("tries: runs compare only with the same tries, and a model-shaped run needs at least 3", () => {
  const rows: Array<[string, "dev" | "held-out" | "regression", boolean]> = [
    ["h1", "held-out", false],
    ["h2", "held-out", true],
  ];
  const once = run(rows);
  const thrice = { ...run(rows), tries: 3 };
  assert.match(verdictLine(compareScored(once, thrice)), /different number of times \(1 and 3\)/);
  const shapedOnce = { ...run(rows), modelShaped: true };
  assert.match(
    verdictLine(compareScored(once, shapedOnce)),
    /a model shaped turns in this run with 1 try per row/,
  );
  const shapedThrice = { ...run(rows), tries: 3, modelShaped: true };
  assert.equal(compareScored(thrice, shapedThrice).verdict.kind, "no-change");
});
