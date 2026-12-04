import assert from "node:assert/strict";
import test from "node:test";
import { earliestMove, hindsight, interestBetween, monthBounds, rateOn } from "./index.js";

/**
 * Figures chosen to check by hand: £36,500 at 3.65% earns exactly 365p a day,
 * and at half that rate (1.825%) 182.5p a day.
 */
const BALANCE = 3_650_000;
const STEADY = [{ from: "2020-01-01", ratePercent: 3.65 }];
/** The provider halves the rate on 10 August. */
const CUT = [
  { from: "2020-01-01", ratePercent: 3.65 },
  { from: "2026-08-10", ratePercent: 1.825 },
];
const MONTHS = ["2026-07", "2026-08", "2026-09"];

test("the rate in force on a day is the latest one that had started", () => {
  assert.equal(rateOn(CUT, "2026-08-09"), 3.65);
  assert.equal(rateOn(CUT, "2026-08-10"), 1.825);
  assert.equal(rateOn(CUT, "2019-12-31"), 0, "no rate before the first period");
});

test("interest builds daily, so a cut part-way through a month counts from its day", () => {
  const { from, to } = monthBounds("2026-08");
  assert.deepEqual({ from, to }, { from: "2026-08-01", to: "2026-09-01" });
  assert.equal(interestBetween(BALANCE, STEADY, from, to), 31 * 365);
  // 9 days at 365p, then 22 days at 182.5p.
  assert.equal(interestBetween(BALANCE, CUT, from, to), 9 * 365 + 22 * 182.5);
});

test("a move arrives the same day for instant access, after notice, or at maturity", () => {
  assert.equal(earliestMove({ kind: "instant" }, "2026-08-10"), "2026-08-10");
  assert.equal(earliestMove({ kind: "notice", days: 30 }, "2026-08-10"), "2026-09-09");
  assert.equal(
    earliestMove({ kind: "fixed", maturesOn: "2027-03-15" }, "2026-08-10"),
    "2027-03-15",
  );
});

test("instant access: the move is possible the day the alternative pays more", () => {
  const result = hindsight({
    balanceMinor: BALANCE,
    held: CUT,
    access: { kind: "instant" },
    alternative: STEADY,
    months: MONTHS,
  });
  assert.equal(result.betterFrom, "2026-08-10");
  assert.equal(result.movedOn, "2026-08-10");
  assert.deepEqual(
    result.months.map((m) => [m.month, m.actualMinor, m.alternativeMinor]),
    [
      ["2026-07", 31 * 365, 31 * 365],
      ["2026-08", 9 * 365 + 22 * 182.5, 31 * 365],
      ["2026-09", 30 * 182.5, 30 * 365],
    ],
  );
});

test("a notice account only moves once its notice has run", () => {
  const result = hindsight({
    balanceMinor: BALANCE,
    held: CUT,
    access: { kind: "notice", days: 30 },
    alternative: STEADY,
    months: MONTHS,
  });
  assert.equal(result.betterFrom, "2026-08-10");
  assert.equal(result.movedOn, "2026-09-09");
  const [, august, september] = result.months;
  assert.equal(august?.alternativeMinor, august?.actualMinor, "still in the account in August");
  // 8 days still at the cut rate, then 22 days in the alternative.
  assert.equal(september?.alternativeMinor, 8 * 182.5 + 22 * 365);
});

test("a fixed term cannot move before maturity, so both lines are the same", () => {
  const result = hindsight({
    balanceMinor: BALANCE,
    held: CUT,
    access: { kind: "fixed", maturesOn: "2027-03-15" },
    alternative: STEADY,
    months: MONTHS,
  });
  assert.equal(result.betterFrom, "2026-08-10");
  assert.equal(result.movedOn, null);
  assert.equal(result.alternativeTotalMinor, result.actualTotalMinor);
});

test("when the alternative never pays more, nothing moves", () => {
  const result = hindsight({
    balanceMinor: BALANCE,
    held: STEADY,
    access: { kind: "instant" },
    alternative: CUT,
    months: MONTHS,
  });
  assert.equal(result.betterFrom, null);
  assert.equal(result.movedOn, null);
  assert.equal(result.alternativeTotalMinor, result.actualTotalMinor);
});
