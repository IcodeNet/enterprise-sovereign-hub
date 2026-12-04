/**
 * The saved goal as facts the composer may restate (owner decisions
 * 2026-11-04). The same facts are written into the prompt and counted as
 * evidence by the grounding check, so "your £30,000.00 goal" is grounded and
 * any other figure about the goal (how much more, how long) is not.
 */
import { formatGbp } from "../agent/eunomia-agent.js";
import type { AccessNeed, GoalPurpose, GoalRecord } from "./goal-store.js";

export interface GoalFact {
  label: string;
  value: string;
}

/** What the trace records: which goal, and which version of it, was in force for a turn. */
export interface GoalRef {
  goalId: string;
  version: number;
}

const PURPOSE: Record<GoalPurpose, string> = {
  house_deposit: "A home deposit",
  emergency_fund: "A rainy-day fund",
  big_purchase: "A big purchase",
  other: "Something else",
};

const ACCESS: Record<AccessNeed, string> = {
  any_time: "At any time",
  within_3_months: "Within 3 months",
  within_a_year: "Within a year",
  not_before_target: "Not before the target date",
};

export function goalRef(goal: GoalRecord | null | undefined): GoalRef | null {
  return goal ? { goalId: goal.goalId, version: goal.version } : null;
}

export function goalFacts(goal: GoalRecord): GoalFact[] {
  const by = new Date(`${goal.targetDate}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return [
    { label: "Saving for", value: PURPOSE[goal.purpose] },
    // The customer's own words, masked when stored; data like everything else in the fence.
    ...(goal.note ? [{ label: "In their words", value: goal.note }] : []),
    { label: "Target amount", value: formatGbp(goal.targetMinorUnits) },
    { label: "Target date", value: by },
    { label: "May need the money", value: ACCESS[goal.accessNeed] },
    { label: "Risk profile", value: goal.riskProfile },
    { label: "Include ISA products", value: goal.includeIsa ? "yes" : "no" },
    { label: "Stated or confirmed by the customer on", value: goal.validFrom.slice(0, 10) },
  ];
}
