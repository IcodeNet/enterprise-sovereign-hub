/**
 * The savings engine (owner decision 2026-11-04: a package in the same
 * deployment, not the agent and not its own service). Pure, deterministic
 * money calculations: no model, no network, no clock (every date is passed
 * in). Tools call it; a model only words what it returns, so no figure a
 * customer sees is ever worked out by a model.
 *
 * Conventions, stated once:
 * - Dates are ISO calendar dates ("2026-08-01"), in UTC.
 * - Money is in minor units (pence), whole numbers.
 * - Interest builds daily: balance x yearly rate / 365 for each day, the
 *   usual method for UK savings, so a rate change part-way through a month
 *   counts from its own day. Sums are rounded once, at the end of a period.
 */

/** A rate and the day it took effect; a history is these, oldest first. */
export interface RatePeriod {
  from: string;
  ratePercent: number;
}

/** What limits when money can move out of an account. */
export type AccessRule =
  | { kind: "instant" }
  | { kind: "notice"; days: number }
  | { kind: "fixed"; maturesOn: string };

const DAY_MS = 86_400_000;

export function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** "2026-08" -> "2026-08-01" and the first day of the next month. */
export function monthBounds(month: string): { from: string; to: string } {
  const start = new Date(`${month}-01T00:00:00Z`);
  const next = new Date(start);
  next.setUTCMonth(start.getUTCMonth() + 1);
  return { from: `${month}-01`, to: next.toISOString().slice(0, 10) };
}

/** The rate in force on a day: the latest period that started on or before it; 0 before the first. */
export function rateOn(history: readonly RatePeriod[], date: string): number {
  let rate = 0;
  for (const period of history) {
    if (period.from <= date) rate = period.ratePercent;
    else break;
  }
  return rate;
}

/** Unrounded interest for one day, in minor units. */
function dayInterest(balanceMinor: number, ratePercent: number): number {
  return (balanceMinor * ratePercent) / 100 / 365;
}

/** Interest from `from` (included) to `to` (not included), rounded to whole pence. */
export function interestBetween(
  balanceMinor: number,
  history: readonly RatePeriod[],
  from: string,
  to: string,
): number {
  let total = 0;
  for (let day = from; day < to; day = addDays(day, 1)) {
    total += dayInterest(balanceMinor, rateOn(history, day));
  }
  return Math.round(total);
}

/**
 * The first day money could be in another product if the customer decided
 * on `decidedOn`: the same day for instant access, after the notice period
 * for a notice account, and not before maturity for a fixed term.
 */
export function earliestMove(access: AccessRule, decidedOn: string): string {
  if (access.kind === "instant") return decidedOn;
  if (access.kind === "notice") return addDays(decidedOn, access.days);
  return access.maturesOn > decidedOn ? access.maturesOn : decidedOn;
}

export interface HindsightInput {
  balanceMinor: number;
  /** The rate history of the customer's own account. */
  held: readonly RatePeriod[];
  access: AccessRule;
  /** The rate history of one product of the same type (same access, ISA and term). */
  alternative: readonly RatePeriod[];
  /** Whole months to compare, oldest first ("2026-05"). */
  months: readonly string[];
}

export interface HindsightResult {
  /** The first day the alternative paid more, within the months compared; null if it never did. */
  betterFrom: string | null;
  /** The first day the money could have been in the alternative; null if no move was possible in time. */
  movedOn: string | null;
  months: Array<{ month: string; actualMinor: number; alternativeMinor: number }>;
  actualTotalMinor: number;
  alternativeTotalMinor: number;
}

/**
 * Looking back only (a past fact, not advice): what the account earned in
 * each month, next to what the same balance would have earned had it moved
 * to the alternative at the first moment a real move was possible. The move
 * is considered from the first day the alternative paid more; a notice
 * account arrives after its notice, a fixed term only at maturity. Before the
 * money arrives, the alternative line earns what the account earned.
 */
export function hindsight(input: HindsightInput): HindsightResult {
  const first = input.months[0];
  const last = input.months.at(-1);
  if (first === undefined || last === undefined) {
    return {
      betterFrom: null,
      movedOn: null,
      months: [],
      actualTotalMinor: 0,
      alternativeTotalMinor: 0,
    };
  }
  const windowFrom = monthBounds(first).from;
  const windowTo = monthBounds(last).to;

  let betterFrom: string | null = null;
  for (let day = windowFrom; day < windowTo; day = addDays(day, 1)) {
    if (rateOn(input.alternative, day) > rateOn(input.held, day)) {
      betterFrom = day;
      break;
    }
  }
  const arrives = betterFrom === null ? null : earliestMove(input.access, betterFrom);
  const movedOn = arrives !== null && arrives < windowTo ? arrives : null;

  /** The path had the customer moved: their own rate until the money arrives, the alternative's after. */
  const pathRate = (day: string) =>
    movedOn !== null && day >= movedOn ? rateOn(input.alternative, day) : rateOn(input.held, day);

  const months = input.months.map((month) => {
    const { from, to } = monthBounds(month);
    let alternative = 0;
    for (let day = from; day < to; day = addDays(day, 1)) {
      alternative += dayInterest(input.balanceMinor, pathRate(day));
    }
    return {
      month,
      actualMinor: interestBetween(input.balanceMinor, input.held, from, to),
      alternativeMinor: Math.round(alternative),
    };
  });
  return {
    betterFrom,
    movedOn,
    months,
    actualTotalMinor: months.reduce((sum, m) => sum + m.actualMinor, 0),
    alternativeTotalMinor: months.reduce((sum, m) => sum + m.alternativeMinor, 0),
  };
}
