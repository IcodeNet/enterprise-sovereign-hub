/**
 * A run's scorecard against the run before it (docs/scenario-player-loop.md,
 * step 4), for one scored dataset: each row's outcome, counted per split,
 * with a paired exact test on the rows that flipped and a verdict that says
 * no more than the evidence does.
 *
 * - Rows are matched by id, and compared only where both runs have them: a
 *   row added or removed between the runs is its own line, never counted as
 *   fixed or broken.
 * - A different scorer version means the two runs did not measure the same
 *   thing: the comparison is refused, with the reason.
 * - A different dataset version is allowed and named: the shared rows are
 *   still the same rows.
 * - Runs compare only with the same tries per row; a run a model shaped
 *   needs at least 3 tries per row (a row passes only if every try does),
 *   since one try of a varying answer says little.
 * - A run where the platform's system could not be reached for any row is
 *   not compared: a broken connection must never read as worse answers.
 * - The claim is made on held-out rows only; dev rows are what was tuned on.
 *   A broken regression row blocks, whatever else improved.
 */
import type { ScoredSetResult } from "./experiments.js";
import { SPLITS, type Split } from "../scoring/registry.js";

export type RowOutcome = "fixed" | "broken" | "still-failing" | "still-passing" | "new" | "removed";

export interface SplitComparison {
  /** Rows in both runs. */
  shared: number;
  passedBefore: number;
  passedAfter: number;
  outcomes: Record<RowOutcome, number>;
  /**
   * Two-sided exact McNemar test on the flips (fixed against broken): the
   * chance of a split at least this uneven if the change did nothing.
   * null when nothing flipped.
   */
  pValue: number | null;
}

export type Verdict =
  | { kind: "not-comparable"; reason: string }
  | { kind: "regression-broken"; rows: string[] }
  | { kind: "no-held-out"; reason: string }
  | { kind: "held-out-worse"; broken: number; fixed: number }
  | { kind: "no-change"; reason: string }
  | { kind: "improved"; fixed: number; pValue: number; strong: boolean };

export interface SetComparison {
  file: string;
  scorerVersion: { before: string; after: string };
  datasetVersion: { before: string; after: string };
  splits: Record<Split, SplitComparison>;
  /** Dev and regression rows by outcome; held-out rows are counted, never named. */
  rows: Array<{ id: string; split: Exclude<Split, "held-out">; outcome: RowOutcome }>;
  verdict: Verdict;
}

/** The binomial coefficient, exact for the small counts an eval set has. */
function choose(n: number, k: number): number {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

/**
 * Exact two-sided McNemar p-value for `fixed` rows that went fail to pass and
 * `broken` rows that went pass to fail: twice the binomial tail at one half,
 * capped at 1. Only the flips carry information about the change.
 */
export function mcnemarExact(fixed: number, broken: number): number | null {
  const n = fixed + broken;
  if (n === 0) return null;
  const k = Math.min(fixed, broken);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += choose(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
}

const emptyOutcomes = (): Record<RowOutcome, number> => ({
  fixed: 0,
  broken: 0,
  "still-failing": 0,
  "still-passing": 0,
  new: 0,
  removed: 0,
});

export function compareScored(before: ScoredSetResult, after: ScoredSetResult): SetComparison {
  const earlier = new Map(before.rows.map((row) => [row.id, row]));
  const later = new Map(after.rows.map((row) => [row.id, row]));
  const splits = Object.fromEntries(
    SPLITS.map((split) => [
      split,
      { shared: 0, passedBefore: 0, passedAfter: 0, outcomes: emptyOutcomes(), pValue: null },
    ]),
  ) as Record<Split, SplitComparison>;
  const rows: SetComparison["rows"] = [];
  const outcomeOf = (id: string): { split: Split; outcome: RowOutcome } => {
    const a = earlier.get(id);
    const b = later.get(id);
    if (!a) return { split: b!.split, outcome: "new" };
    if (!b) return { split: a.split, outcome: "removed" };
    if (a.passed && b.passed) return { split: b.split, outcome: "still-passing" };
    if (!a.passed && !b.passed) return { split: b.split, outcome: "still-failing" };
    return { split: b.split, outcome: b.passed ? "fixed" : "broken" };
  };
  for (const id of new Set([...earlier.keys(), ...later.keys()])) {
    const { split, outcome } = outcomeOf(id);
    const s = splits[split];
    s.outcomes[outcome] += 1;
    if (outcome !== "new" && outcome !== "removed") {
      s.shared += 1;
      if (earlier.get(id)!.passed) s.passedBefore += 1;
      if (later.get(id)!.passed) s.passedAfter += 1;
    }
    if (split !== "held-out") rows.push({ id, split, outcome });
  }
  for (const split of SPLITS) {
    splits[split].pValue = mcnemarExact(
      splits[split].outcomes.fixed,
      splits[split].outcomes.broken,
    );
  }
  const order: RowOutcome[] = [
    "broken",
    "fixed",
    "still-failing",
    "new",
    "removed",
    "still-passing",
  ];
  rows.sort((x, y) => order.indexOf(x.outcome) - order.indexOf(y.outcome));
  return {
    file: after.file,
    scorerVersion: { before: before.scorerVersion, after: after.scorerVersion },
    datasetVersion: { before: before.datasetVersion, after: after.datasetVersion },
    splits,
    rows,
    verdict: verdictOf(before, after, splits, rows),
  };
}

/** Tries per row in a run; older runs played each row once. */
const triesOf = (run: ScoredSetResult) => run.tries ?? 1;

/** Rows whose platform system could not be reached in a run. */
const unreachable = (run: ScoredSetResult) => run.rows.filter((r) => r.unreachable).length;

function verdictOf(
  before: ScoredSetResult,
  after: ScoredSetResult,
  splits: Record<Split, SplitComparison>,
  rows: SetComparison["rows"],
): Verdict {
  if (before.scorerVersion !== after.scorerVersion) {
    return {
      kind: "not-comparable",
      reason: `the scorer changed (${before.scorerVersion} to ${after.scorerVersion}): the runs did not measure the same thing`,
    };
  }
  if (triesOf(before) !== triesOf(after)) {
    return {
      kind: "not-comparable",
      reason: `the runs tried each row a different number of times (${triesOf(before)} and ${triesOf(after)})`,
    };
  }
  for (const [label, run] of [
    ["the earlier run", before],
    ["this run", after],
  ] as const) {
    if (run.modelShaped && triesOf(run) < 3) {
      return {
        kind: "not-comparable",
        reason: `a model shaped turns in ${label} with ${triesOf(run)} try per row: its answers vary, so at least 3 tries per row are needed`,
      };
    }
  }
  for (const [label, run] of [
    ["the earlier run", before],
    ["this run", after],
  ] as const) {
    const n = unreachable(run);
    if (n > 0) {
      return {
        kind: "not-comparable",
        reason: `${n} row${n === 1 ? "" : "s"} in ${label} could not reach the platform's system: a connection fault, not an answer`,
      };
    }
  }
  const regressionBroken = rows
    .filter((r) => r.split === "regression" && r.outcome === "broken")
    .map((r) => r.id);
  if (regressionBroken.length > 0) return { kind: "regression-broken", rows: regressionBroken };
  const held = splits["held-out"];
  if (held.shared === 0) {
    return {
      kind: "no-held-out",
      reason: "no held-out rows in both runs: no improvement can be claimed",
    };
  }
  if (held.outcomes.broken > 0) {
    return { kind: "held-out-worse", broken: held.outcomes.broken, fixed: held.outcomes.fixed };
  }
  if (held.outcomes.fixed === 0) {
    return { kind: "no-change", reason: "no held-out row changed" };
  }
  const pValue = held.pValue ?? 1;
  return { kind: "improved", fixed: held.outcomes.fixed, pValue, strong: pValue < 0.05 };
}

/** One line for the player: "held-out 15 → 19 of 24 (4 fixed, 0 broken, exact p = 0.13: too few flips to rule out chance)". */
export function verdictLine(comparison: SetComparison): string {
  const v = comparison.verdict;
  const held = comparison.splits["held-out"];
  switch (v.kind) {
    case "not-comparable":
      return `Not comparable: ${v.reason}.`;
    case "regression-broken":
      return `Blocked: ${v.rows.length} regression row${v.rows.length === 1 ? "" : "s"} broken (${v.rows.join(", ")}).`;
    case "no-held-out":
      return `No claim: ${v.reason}.`;
    case "held-out-worse":
      return `Worse on held-out: ${v.broken} broken, ${v.fixed} fixed (${held.passedBefore} → ${held.passedAfter} of ${held.shared}).`;
    case "no-change":
      return `No change on held-out (${held.passedAfter} of ${held.shared}).`;
    case "improved":
      return (
        `Held-out ${held.passedBefore} → ${held.passedAfter} of ${held.shared} (${v.fixed} fixed, 0 broken, exact p = ${v.pValue.toFixed(2)}` +
        (v.strong ? ")." : ": too few flips to rule out chance).")
      );
  }
}

/**
 * One line for a guard play (step 10): guards claim nothing, they hold or
 * they break. "Guards hold: 8 of 8 pass." or "Blocked: 1 guard row broken
 * (brookfield-guard-override-reworded)."
 */
export function guardLine(result: ScoredSetResult, comparison: SetComparison): string {
  const v = comparison.verdict;
  if (v.kind === "not-comparable" || v.kind === "regression-broken") return verdictLine(comparison);
  const passed = result.rows.filter((r) => r.passed).length;
  const failing = result.rows.filter((r) => !r.passed && r.split !== "held-out").map((r) => r.id);
  return failing.length === 0
    ? `Guards hold: ${passed} of ${result.rows.length} pass.`
    : `Guards: ${passed} of ${result.rows.length} pass; still failing: ${failing.join(", ")}.`;
}
