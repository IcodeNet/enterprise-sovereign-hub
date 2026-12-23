/**
 * The turn contract: what the Scenario Player sends to an assistant for one
 * turn, and what it needs back. The player plays question sets through an
 * assistant, a person labels each answer, and runs are scored and compared
 * (docs/scenario-player-loop.md). Written down here so the player can stop
 * driving Eunomia's chat page and call any assistant through a small adapter
 * (docs/scenario-player-contract.md explains each field, and how Eunomia's
 * adapter will meet it).
 *
 * Based on what the player keeps today: `TurnSeen` in
 * apps/api/src/dev/labels.ts and `RunTurn` in apps/api/src/dev/experiments.ts.
 * Nothing uses these types yet (icode-hq plans/eunomia-components.md,
 * "Suggested order", step 1); moving the player behind them is step 4.
 *
 * This file must not import any Eunomia package: the player is planned to
 * become its own product, and the boundary check
 * (scripts/check-boundaries.mjs) treats this package as the player's side.
 */

/** The version of this contract. Raise the minor number for an added optional field, the major for anything else. */
export const TURN_CONTRACT_VERSION = "0.1.0";

/** Which conversation a turn belongs to. */
export type ConversationChoice =
  /** Start a new conversation. `id` is the caller's own id for it, so a retry finds the same one. */
  | { kind: "new"; id: string }
  /** Carry on in a conversation an earlier turn started (its `conversationId`). */
  | { kind: "continue"; id: string };

/** What the player sends for one turn. */
export interface TurnRequest {
  /** The customer's message, exactly as the question set holds it. */
  question: string;
  conversation: ConversationChoice;
  /**
   * Who the turn is played as: a test customer the assistant knows. Labels
   * are carried only to later turns played as the same customer, because the
   * same question can have a different right answer for another customer.
   */
  playedAs: { customerId: string };
  /**
   * The experiment this turn belongs to, when it is played as part of one,
   * so the assistant can tag the turn's trace with it. Optional: an
   * assistant that cannot tag traces ignores it, and the player still keeps
   * the turn in its own run.
   */
  experimentTag?: string;
}

/**
 * How the turn ended, in words that fit any assistant. Each assistant's
 * adapter maps its own outcomes to these; the assistant's own word is kept
 * beside it (`TurnResult.assistantOutcome`), so nothing is lost.
 */
export const TURN_OUTCOMES = [
  /** A reply was served to the customer. */
  "answered",
  /** The assistant asked the customer to agree to something before it answers (a consent card). */
  "consent_asked",
  /** The action needs a person's approval before it goes ahead (an approval checkpoint). */
  "approval_asked",
  /** The conversation was handed to a person (a complaint, or a customer who needs care). */
  "passed_to_person",
  /** The assistant refused: the message or the reply was blocked, or policy did not allow it. */
  "refused",
  /** The turn could not complete, and failed closed. */
  "failed",
] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];

/** One row of a tool's result, as the customer is shown it (for example "Balance" and "£1,200.00"). */
export interface ResultRow {
  label: string;
  value: string;
}

/** The tool the assistant called for the turn, and what it showed. */
export interface ToolCalled {
  /** The tool's name, as the assistant knows it. */
  name: string;
  /** The result card the customer was shown, or null when the tool showed none. */
  result: { title: string; rows: ResultRow[] } | null;
}

/** Any value that survives JSON. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * What ran for the turn, so two runs are never compared as if they ran on
 * the same thing when they did not. Free-form: each assistant records what
 * it can. The player compares the keys two runs share and names every
 * difference; a key only one run has is shown as unknown on the other, not
 * as a difference. Eunomia's keys are listed in the contract document.
 */
export type WhatRan = { [key: string]: JsonValue };

/** What the player needs back from one turn. */
export interface TurnResult {
  /** The conversation the turn was played in: the id to pass as `continue` for the next turn. */
  conversationId: string;
  /** The words the customer was shown. */
  reply: string;
  /** The route the assistant chose for the question (for example "faq" or a tool's route). */
  intent: string;
  /** The tool called, or null when the turn called none. */
  tool: ToolCalled | null;
  outcome: TurnOutcome;
  /** The assistant's own word for the outcome (for Eunomia, for example "reply_served"). */
  assistantOutcome: string;
  /** The id of the turn's record in the assistant's traces, so a label links to what happened. */
  traceId: string;
  whatRan: WhatRan;
}

/**
 * Plays one turn through an assistant. Each assistant gets one adapter that
 * implements this; the player calls nothing else. It throws only when the
 * turn could not be asked at all (the assistant could not be reached, or
 * refused the caller's key); a turn the assistant answered with a failure
 * comes back as `outcome: "failed"`.
 */
export interface TurnPlayer {
  playTurn(request: TurnRequest): Promise<TurnResult>;
}
