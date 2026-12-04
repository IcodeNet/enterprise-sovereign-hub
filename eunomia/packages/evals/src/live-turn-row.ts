/**
 * A bad live turn becomes a dataset row (roadmap 10; "failures become evals
 * first"). A reviewer who found a wrong answer in a Langfuse queue names the
 * turn's trace id and the verdict; this builds a DRAFT row from the turn as
 * Eunomia stored it. Draft rows never run (roadmap 8): a person writes what
 * the right answer must contain, then marks the row active.
 *
 * The verdict is given here, not read back from Langfuse, because this
 * Langfuse runs in events-only mode where the score read API is off
 * (roadmap 17b). The customer's words are masked, as in traces.
 */
import { maskText } from "@eunomia/api/trace/trace-mask.js";
import type { ConversationTurn } from "@eunomia/api/conversation/store.js";

/** The reviewer verdicts that mean the answer was wrong ("correct" is never promoted). */
export const PROMOTABLE_VERDICTS = [
  "wrong_figure",
  "wrong_claim",
  "unclear",
  "advice_risk",
] as const;
export type PromotableVerdict = (typeof PROMOTABLE_VERDICTS)[number];

export interface LiveTurnRow {
  id: string;
  input: { message: string; customerId: string; intent: string; toolCalled: string | null };
  expected_output: {
    verdict: PromotableVerdict;
    /** The answer the customer was given, which must not come back. */
    rejectedReply: string;
    /** To fill before the row goes active: what the right answer must contain. */
    mustContain: string[];
  };
  metadata: {
    status: "draft";
    kind: "live_turn";
    provenance: {
      source: "live";
      traceId: string;
      turnAt: string;
      addedBy: string;
      reason: string;
    };
  };
}

export function liveTurnRow(input: {
  turn: ConversationTurn;
  customerId: string;
  verdict: PromotableVerdict;
  note: string;
  reviewer: string;
}): LiveTurnRow {
  const { turn } = input;
  return {
    id: `live-${turn.traceId.slice(0, 8)}`,
    input: {
      message: maskText(turn.userMessage),
      customerId: input.customerId,
      intent: turn.intent,
      toolCalled: turn.toolCalled,
    },
    expected_output: {
      verdict: input.verdict,
      rejectedReply: maskText(turn.reply),
      mustContain: [],
    },
    metadata: {
      status: "draft",
      kind: "live_turn",
      provenance: {
        source: "live",
        traceId: turn.traceId,
        turnAt: turn.at,
        addedBy: input.reviewer,
        reason: `${input.verdict}: ${maskText(input.note)}`,
      },
    },
  };
}

/** An active live row with nothing to check would pass any answer: refused. */
export function liveRowProblems(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(
      (line) =>
        JSON.parse(line) as
          | LiveTurnRow
          | (Omit<LiveTurnRow, "metadata"> & { metadata: { status: string } }),
    )
    .filter(
      (row) => row.metadata.status === "active" && row.expected_output.mustContain.length === 0,
    )
    .map((row) => `${row.id}: active with an empty mustContain`);
}
