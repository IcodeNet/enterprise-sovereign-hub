import type { RealtimeEvent, ToolResult } from "./types";

/** What GET /v1/approvals/:id returns, as far as the chat needs it. */
export type ApprovalView = {
  approvalId: string;
  status: "pending" | "approved" | "rejected" | "expired" | "executing" | "executed" | "failed";
  actionType: string;
  result?: { reply: string; title: string; rows: Array<{ label: string; value: string }> };
};

/**
 * Whether the watch can stop: the approval has its final outcome. "approved"
 * is not final: the API records the decision, then runs the action, then
 * records "executed" or "failed". A check that landed between the two used
 * to stop the watch with no outcome, so the customer never saw the spread
 * (the e2e test that failed about one run in five, open since 4 Nov).
 * "executing" (a server has claimed the approved action and is running it) is
 * not final either.
 */
export function approvalSettled(status: ApprovalView["status"] | undefined): boolean {
  return (
    status !== undefined && status !== "pending" && status !== "approved" && status !== "executing"
  );
}

/**
 * The chat message that tells the customer how a reviewer decided. Only an
 * executed approval with a result shows figures, and those come from the
 * server; every other outcome says plainly that nothing was shown.
 */
export function approvalOutcomeMessage(
  record: ApprovalView | null,
): { content: string; toolResult: ToolResult | null } | null {
  if (!record) return null;
  switch (record.status) {
    case "executed":
      return record.result
        ? {
            content: record.result.reply,
            toolResult: { title: record.result.title, rows: record.result.rows },
          }
        : { content: "A reviewer approved your request and it has been run.", toolResult: null };
    case "rejected":
      return {
        content: "A reviewer did not approve this request, so nothing was run or shown.",
        toolResult: null,
      };
    case "failed":
      return {
        content: "This could not be completed safely, so nothing was shown. Please ask again.",
        toolResult: null,
      };
    case "expired":
      return {
        content:
          "Your request expired before a reviewer checked it. Please ask again if you still want it.",
        toolResult: null,
      };
    default:
      return null;
  }
}

/**
 * The API announces each reviewer decision on the live stream
 * (`approval_decided`), so the chat need not wait for its next poll. Events
 * arrive newest first; this returns a key for the latest decision, which
 * changes whenever a new one arrives, or null when there is none. The event
 * names no approval id, so it is only a nudge: the record is still read from
 * the API before anything is shown.
 */
export function latestApprovalDecision(events: RealtimeEvent[]): string | null {
  const decided = events.find((event) => event.type === "approval_decided");
  return decided ? `${decided.timestamp} ${decided.message}` : null;
}
