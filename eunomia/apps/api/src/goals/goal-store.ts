/**
 * The customer's savings goal (owner decisions 2026-11-04): asked for on a
 * card, never acted on unless the customer stated or confirmed it, and kept
 * as its own record, not in chat history (history is trimmed, so a goal kept
 * only there would drop out of the model's view).
 *
 * Every change is a new version; the previous one is closed with an end time,
 * so an audit can tell which goal was in force when an answer was given.
 * Withdrawing ends the current version at once. Store choice: Postgres
 * (decision 0001, revised 2026-11-04); an in-memory adapter for unit tests.
 */
import { RISK_PROFILES } from "../agent/consent.js";
import { maskText } from "../trace/trace-mask.js";

export const GOAL_CARD_VERSION = "goal/v1";

export const GOAL_PURPOSES = ["house_deposit", "emergency_fund", "big_purchase", "other"] as const;
export type GoalPurpose = (typeof GOAL_PURPOSES)[number];
export const ACCESS_NEEDS = [
  "any_time",
  "within_3_months",
  "within_a_year",
  "not_before_target",
] as const;
export type AccessNeed = (typeof ACCESS_NEEDS)[number];
/** The optimiser's own risk names, so the customer meets one set of words on both cards. */
export { RISK_PROFILES };
export type GoalRiskProfile = (typeof RISK_PROFILES)[number];

export interface GoalInput {
  purpose: GoalPurpose;
  /** The customer's own words when purpose is "other" (masked before storing). */
  note?: string;
  targetMinorUnits: number;
  /** ISO date, YYYY-MM-DD. */
  targetDate: string;
  accessNeed: AccessNeed;
  riskProfile: GoalRiskProfile;
  includeIsa: boolean;
  /** "stated" on the card; "confirmed" when the customer said yes to a suggested goal. */
  source: "stated" | "confirmed";
  /**
   * The chat turn the goal came from. A confirmed suggestion always has one;
   * a goal stated on the card outside a turn has none.
   */
  fromTraceId?: string;
}

export interface GoalRecord extends GoalInput {
  goalId: string;
  customerId: string;
  version: number;
  cardVersion: string;
  validFrom: string;
  /** Null while in force; set when changed or withdrawn. */
  validTo: string | null;
  endedBy: "changed" | "withdrawn" | null;
}

export interface GoalStore {
  current(customerId: string): Promise<GoalRecord | null>;
  /** Sets a new version, closing the one in force. */
  set(customerId: string, input: GoalInput, at: string, goalId: string): Promise<GoalRecord>;
  /** Ends the goal in force; false when there was none. */
  withdraw(customerId: string, at: string): Promise<boolean>;
  /** Every version, oldest first. */
  history(customerId: string): Promise<GoalRecord[]>;
  /** A deletion request: every version of this customer's goals; returns how many. */
  deleteCustomer(customerId: string): Promise<number>;
}

export class MemoryGoalStore implements GoalStore {
  private rows: GoalRecord[] = [];

  public async current(customerId: string) {
    return this.rows.find((r) => r.customerId === customerId && r.validTo === null) ?? null;
  }

  public async set(customerId: string, input: GoalInput, at: string, goalId: string) {
    const previous = await this.current(customerId);
    if (previous) Object.assign(previous, { validTo: at, endedBy: "changed" as const });
    const record: GoalRecord = {
      ...input,
      ...(input.note ? { note: maskText(input.note) } : {}),
      goalId,
      customerId,
      version: this.rows.filter((r) => r.customerId === customerId).length + 1,
      cardVersion: GOAL_CARD_VERSION,
      validFrom: at,
      validTo: null,
      endedBy: null,
    };
    this.rows.push(record);
    return structuredClone(record);
  }

  public async withdraw(customerId: string, at: string) {
    const previous = await this.current(customerId);
    if (!previous) return false;
    Object.assign(previous, { validTo: at, endedBy: "withdrawn" as const });
    return true;
  }

  public async history(customerId: string) {
    return structuredClone(this.rows.filter((r) => r.customerId === customerId));
  }

  public async deleteCustomer(customerId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.customerId !== customerId);
    return before - this.rows.length;
  }
}
