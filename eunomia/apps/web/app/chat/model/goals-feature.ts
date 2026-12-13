/**
 * The hook between the chat page (core) and a domain that keeps a customer
 * goal (E01 PR 6, slice 2; the API side is `apps/api/src/domain/goals-feature.ts`).
 * The page knows only these shapes. The savings goal screens implement them in
 * `../features/goals.tsx`, which the page loads by name, and only when the
 * installation's `features.goals` is on (see `../hooks/useGoalsFeature.ts`).
 */
import type { ComponentType } from "react";

/**
 * Asks from elsewhere on the page: a suggested goal the customer said yes to
 * (open the card with it, saved as confirmed from that turn), or a chat
 * request to change or remove the goal (open the card, or its removal
 * question). `purpose` is the domain's own word for the goal, as the API sent it.
 */
export type GoalRequest =
  | { kind: "suggested"; purpose: string; fromTraceId: string; nonce: number }
  | { kind: "change" | "remove"; nonce: number };

/** What the core reads of one saved goal version in the customer record; the domain reads the rest. */
export type RecordGoal = {
  goalId: string;
  version: number;
  validFrom: string;
  validTo: string | null;
  endedBy: "changed" | "withdrawn" | null;
  source: string;
};

export type GoalCardProps = {
  /** The signed-in customer's token: the card reads and saves their goal with it. */
  token: string;
  request: GoalRequest | null;
  /** Today as YYYY-MM-DD; passed in so the page decides the clock, not the card. */
  today: string;
  /** Told "<goal id>:<version>" (or "none:0") whenever the goal in force changes. */
  onGoalChange: (key: string) => void;
};

export type GoalSuggestionProps = {
  sentence: string;
  onAccept: () => void;
};

export type GoalsFeature = {
  /** The header button and pop-out for the customer's goal; it holds the goal's state. */
  Card: ComponentType<GoalCardProps>;
  /** "Note this as your goal?" under a reply that mentioned one. */
  SuggestionRow: ComponentType<GoalSuggestionProps>;
  /** One line for a goal version in the customer record: "A home deposit: £30,000 by June 2028". */
  summary: (goal: RecordGoal) => string;
};

/** The key the page uses before a goal is read, and when there is none. */
export const NO_GOAL_KEY = "none:0";
