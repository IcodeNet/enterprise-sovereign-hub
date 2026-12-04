/**
 * The customer's savings goal as the web app sees it (owner decisions
 * 2026-11-04). The card turns what the customer typed into the shape the API
 * stores, and says in plain words what is wrong before anything is sent. The
 * API checks everything again; these checks only save a round trip.
 */
import type { RiskProfile } from "./types";

export const GOAL_PURPOSES = {
  house_deposit: "A home deposit",
  emergency_fund: "A rainy-day fund",
  big_purchase: "A big purchase",
  other: "Something else",
} as const;
export type GoalPurpose = keyof typeof GOAL_PURPOSES;

export const ACCESS_NEEDS = {
  any_time: "At any time",
  within_3_months: "Within 3 months' notice",
  within_a_year: "Within a year",
  not_before_target: "Not before my target date",
} as const;
export type AccessNeed = keyof typeof ACCESS_NEEDS;

export type GoalInput = {
  purpose: GoalPurpose;
  note?: string;
  targetMinorUnits: number;
  targetDate: string;
  accessNeed: AccessNeed;
  riskProfile: RiskProfile;
  includeIsa: boolean;
  source: "stated" | "confirmed";
  fromTraceId?: string;
};

export type GoalRecord = GoalInput & {
  goalId: string;
  version: number;
  validFrom: string;
  validTo: string | null;
  endedBy: "changed" | "withdrawn" | null;
};

/** What the form holds: the customer's own text, before it is checked. */
export type GoalForm = {
  purpose: GoalPurpose | null;
  note: string;
  amount: string;
  targetDate: string;
  accessNeed: AccessNeed | null;
  riskProfile: RiskProfile | null;
  includeIsa: boolean;
};

export const EMPTY_GOAL_FORM: GoalForm = {
  purpose: null,
  note: "",
  amount: "",
  targetDate: "",
  accessNeed: null,
  riskProfile: null,
  includeIsa: false,
};

/** The largest target the API accepts: £100 million. */
const MAX_POUNDS = 100_000_000;

/**
 * "£20,000", "20000" and "20,000.50" all mean the same thing to a customer;
 * anything else is refused rather than guessed at.
 */
export function poundsToMinorUnits(text: string): number | null {
  const cleaned = text.trim().replace(/^£/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const minor = Math.round(Number(cleaned) * 100);
  return minor > 0 && minor <= MAX_POUNDS * 100 ? minor : null;
}

export type GoalCheck = { ok: true; input: GoalInput } | { ok: false; problems: string[] };

/** Every problem at once, in the customer's words, so they can fix them in one go. */
export function checkGoalForm(form: GoalForm, today: string): GoalCheck {
  const problems: string[] = [];
  if (form.purpose === null) problems.push("Choose what you are saving for.");
  if (form.purpose === "other" && form.note.trim() === "") {
    problems.push("Tell us in a few words what you are saving for.");
  }
  if (form.note.trim().length > 200) problems.push("Keep the description under 200 characters.");
  const targetMinorUnits = poundsToMinorUnits(form.amount);
  if (targetMinorUnits === null) problems.push("Enter the amount you want to save, in pounds.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.targetDate)) {
    problems.push("Choose the date you want to reach it by.");
  } else if (form.targetDate <= today) {
    problems.push("The date you want to reach it by must be in the future.");
  }
  if (form.accessNeed === null) problems.push("Choose when you might need the money.");
  if (form.riskProfile === null) problems.push("Choose a risk profile.");

  if (
    problems.length > 0 ||
    form.purpose === null ||
    targetMinorUnits === null ||
    form.accessNeed === null ||
    form.riskProfile === null
  ) {
    return { ok: false, problems };
  }
  const note = form.note.trim();
  return {
    ok: true,
    input: {
      purpose: form.purpose,
      ...(note ? { note } : {}),
      targetMinorUnits,
      targetDate: form.targetDate,
      accessNeed: form.accessNeed,
      riskProfile: form.riskProfile,
      includeIsa: form.includeIsa,
      source: "stated",
    },
  };
}

/** The form filled from the goal in force, so "Change" starts from what is saved. */
export function formFromGoal(goal: GoalRecord): GoalForm {
  return {
    purpose: goal.purpose,
    note: goal.note ?? "",
    amount: (goal.targetMinorUnits / 100).toFixed(goal.targetMinorUnits % 100 === 0 ? 0 : 2),
    targetDate: goal.targetDate,
    accessNeed: goal.accessNeed,
    riskProfile: goal.riskProfile,
    includeIsa: goal.includeIsa,
  };
}

const pounds = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  maximumFractionDigits: 0,
});

/** One line for the goal strip: "A home deposit: £30,000 by June 2028". */
export function goalSummary(goal: GoalRecord): string {
  const what = goal.purpose === "other" && goal.note ? goal.note : GOAL_PURPOSES[goal.purpose];
  const by = new Date(`${goal.targetDate}T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${what}: ${pounds.format(goal.targetMinorUnits / 100)} by ${by}`;
}
