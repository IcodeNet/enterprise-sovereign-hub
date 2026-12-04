/**
 * Live traffic back into labelling (docs/scenario-player-loop.md, step 11):
 * which of a real customer's turns a person should label. A flagged turn's
 * trace joins the "Flagged live turns" queue in Langfuse, where a reviewer
 * gives the same four-class verdict the Scenario Player uses, with a note on
 * the first thing that went wrong.
 *
 * The monitor's own signals are rates over many turns, not single turns, so
 * the flags here are the per-turn facts the turn already records:
 * - stopped: the input guard, the output check or policy refused it;
 * - failed: the turn could not complete (it failed closed);
 * - handed to a person (a complaint or a customer who needs care);
 * - a live model was asked for and the reply came from the rules instead,
 *   or the live check refused the model's reply.
 *
 * Labels on real customers' turns hold their words, so they stay in Langfuse
 * (and later the database, roadmap 11a), never in git like the player's.
 * Turns the developer tools play (an experiment's or a scored play) are not
 * live traffic and are never flagged.
 */
import type { PolicyAuditOutcome } from "../policy-audit/contracts.js";

export const FLAG_REASONS = [
  "stopped",
  "failed",
  "handed_to_person",
  "model_fell_back",
  "model_reply_refused",
] as const;
export type FlagReason = (typeof FLAG_REASONS)[number];

const STOPPED: ReadonlySet<PolicyAuditOutcome> = new Set([
  "input_blocked",
  "output_blocked",
  "policy_denied",
]);

export interface FlagFacts {
  outcome: PolicyAuditOutcome;
  modelMode?: {
    requested: "offline" | "online";
    fallbackReason: string | null;
    verdict?: unknown;
  } | null;
  /** Played by the developer tools: an experiment's turn or a scored play. */
  played: boolean;
}

/** The first reason a turn needs a person's label, or null. */
export function flagFor(facts: FlagFacts): FlagReason | null {
  if (facts.played) return null;
  if (STOPPED.has(facts.outcome)) return "stopped";
  if (facts.outcome === "turn_failed") return "failed";
  if (facts.outcome === "handed_to_person") return "handed_to_person";
  if (facts.modelMode?.verdict) return "model_reply_refused";
  if (facts.modelMode?.requested === "online" && facts.modelMode.fallbackReason) {
    return "model_fell_back";
  }
  return null;
}
