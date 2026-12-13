/**
 * The customer record in the developer view (owner ask 2026-11-04): what the
 * server keeps about the signed-in customer. Plain lines for each part, so
 * the panel reads like the record rather than like its JSON.
 */
import type { RecordGoal } from "./goals-feature";

export type RecordTurn = {
  turnNumber: number;
  at: string;
  traceId: string;
  userMessage: string;
  reply: string;
  intent: string;
  toolCalled: string | null;
};

export type RecordConversation = {
  conversationId: string;
  startedAt: string;
  turns: RecordTurn[];
};

export type RecordHandoff = {
  handoffId: string;
  reference: string;
  traceId: string;
  kind: "urgent_risk" | "vulnerability" | "complaint";
  cue: string;
  message: string;
  createdAt: string;
  status: "open";
};

export type CustomerRecord = {
  customerId: string;
  goal: { current: RecordGoal | null; versions: RecordGoal[] };
  conversations: RecordConversation[];
  conversationCount: number;
  handoffs: RecordHandoff[];
  unavailable: Array<"goal" | "conversations" | "handoffs">;
};

const HANDOFF_KINDS: Record<RecordHandoff["kind"], string> = {
  urgent_risk: "Urgent risk",
  vulnerability: "May need extra care",
  complaint: "Complaint",
};

const UNAVAILABLE: Record<CustomerRecord["unavailable"][number], string> = {
  goal: "the goal",
  conversations: "the conversations",
  handoffs: "the handoff requests",
};

/** "2026-11-03T09:05:00Z" -> "3 Nov 2026, 09:05", in UTC so every developer reads the same time. */
export function recordTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
}

/**
 * "v2, in force since 2 Nov 2026, 10:00: A home deposit: £30,000 by June 2027".
 * The summary after the colon is the domain's (its goal feature's `summary`);
 * without one the line stops at the dates.
 */
export function versionLine(goal: RecordGoal, summary?: string): string {
  const how = goal.source === "confirmed" ? ", confirmed from a chat suggestion" : "";
  const when =
    goal.validTo === null
      ? `in force since ${recordTime(goal.validFrom)}`
      : `${recordTime(goal.validFrom)} to ${recordTime(goal.validTo)}, ${goal.endedBy ?? "ended"}`;
  return `v${goal.version}, ${when}${how}${summary ? `: ${summary}` : ""}`;
}

/** "3 Nov 2026, 09:05 · 4 turns", from the newest turn. */
export function conversationLine(conversation: RecordConversation): string {
  const last = conversation.turns.at(-1)?.at ?? conversation.startedAt;
  const count = conversation.turns.length;
  return `${recordTime(last)} · ${count} ${count === 1 ? "turn" : "turns"}`;
}

/** "Complaint · ref 1A2B3C4D · open · 3 Nov 2026, 09:05". */
export function handoffLine(handoff: RecordHandoff): string {
  return `${HANDOFF_KINDS[handoff.kind]} · ref ${handoff.reference} · ${handoff.status} · ${recordTime(handoff.createdAt)}`;
}

/** Null when the whole record was read; else a sentence naming the parts that were not. */
export function unavailableNotice(record: CustomerRecord): string | null {
  if (record.unavailable.length === 0) return null;
  const parts = record.unavailable.map((part) => UNAVAILABLE[part]);
  return `Could not read ${parts.join(" or ")} just now; the rest of the record is shown.`;
}

/** "Showing the newest 20 of 23 conversations." when some are not shown. */
export function conversationsShown(record: CustomerRecord): string | null {
  return record.conversationCount > record.conversations.length
    ? `Showing the newest ${record.conversations.length} of ${record.conversationCount} conversations.`
    : null;
}
