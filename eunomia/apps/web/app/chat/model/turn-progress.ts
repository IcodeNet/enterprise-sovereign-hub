/**
 * Turn-progress model for the observability pane.
 *
 * This file is plain TypeScript with no React in it. Everything here is derived
 * from facts the browser already saw: the send click and fields on the
 * `/v1/chat` response. We never invent stage timings.
 */

import type { ApprovalView } from "./approval-outcome";
import type { LlmCallView, StageName, TurnTelemetryView } from "./types";

/** Every outcome the API's turn can end with (its PolicyAuditOutcome). */
export type ChatOutcome =
  | "input_blocked"
  | "policy_denied"
  | "policy_misconfiguration"
  | "approval_checkpoint"
  | "output_blocked"
  | "reply_served"
  | "turn_failed"
  | "handed_to_person";

export type TurnProgressStatus =
  | "sending"
  | "completed"
  | "blocked"
  | "awaiting_approval"
  | "approved"
  | "not_approved"
  | "approval_expired"
  | "handed_to_person"
  | "unknown"
  | "failed";

export type TurnProgressCard = {
  id: string;
  /** The customer's message this turn answers: links the card to its turn on the rail. */
  messageId?: string;
  queryPreview: string;
  startedAt: string;
  status: TurnProgressStatus;
  /**
   * True only once an HTTP response came back. The `turn_received` SSE event is
   * per-customer and carries no id the browser can match to its own turn, so it
   * is shown in the live feed but never used as proof for a card.
   */
  apiReceived: boolean;
  traceId?: string;
  /** The approval this turn's checkpoint opened, so the reviewer's decision can update the card. */
  approvalId?: string;
  /** The conversation (the Langfuse session) the turn belongs to. */
  conversationId?: string;
  policyDecision?: "allow" | "deny";
  toolCalled?: string | null;
  outcome?: ChatOutcome;
  intent?: string;
  classifier?: string | null;
  modelUsed?: { mode: "offline" | "online"; model: string | null; fallbackReason: string | null };
  telemetry?: TurnTelemetryView | null;
  /** How many times the page sent this turn again by itself (turn-retry.ts). */
  retries?: number;
};

export type ObservedStepState = "done" | "skipped" | "pending" | "blocked" | "awaiting" | "error";

export type ObservedStep = { label: string; detail: string; state: ObservedStepState };

const STATUS_LABELS: Record<TurnProgressStatus, string> = {
  sending: "Sending",
  completed: "Completed",
  blocked: "Blocked",
  awaiting_approval: "Awaiting approval",
  approved: "Approved by reviewer",
  not_approved: "Not approved",
  approval_expired: "Approval expired",
  handed_to_person: "Handed to a person",
  unknown: "Unknown",
  failed: "Failed",
};

const OUTCOME_LABELS: Record<ChatOutcome, string> = {
  reply_served: "Reply served",
  input_blocked: "Input blocked",
  policy_denied: "Policy denied",
  output_blocked: "Output blocked",
  approval_checkpoint: "Approval checkpoint",
  policy_misconfiguration: "Policy misconfigured",
  turn_failed: "Turn failed",
  handed_to_person: "Handed to a person",
};

export function progressStatusLabel(status: TurnProgressStatus): string {
  return STATUS_LABELS[status];
}

/**
 * Only an explicit `reply_served` counts as success. A 200 response with no
 * outcome field (for example an older API build) must not read as "Completed".
 */
export function statusFromOutcome(outcome: ChatOutcome | undefined): TurnProgressStatus {
  if (outcome === "reply_served") return "completed";
  if (outcome === "approval_checkpoint") return "awaiting_approval";
  // A complaint or a customer who needs care: the reply is served and a person picks it up.
  if (outcome === "handed_to_person") return "handed_to_person";
  if (outcome === "turn_failed") return "failed";
  if (
    outcome === "input_blocked" ||
    outcome === "policy_denied" ||
    outcome === "output_blocked" ||
    // A policy the API could not read fails closed, so nothing ran.
    outcome === "policy_misconfiguration"
  ) {
    return "blocked";
  }
  return "unknown";
}

/**
 * A checkpoint turn ends before the reviewer decides, so its card would say
 * "Awaiting approval" for ever. Once the approval is no longer pending, the
 * card takes the decision from the approval record instead.
 */
export function statusAfterApproval(
  approvalStatus: ApprovalView["status"] | null,
): TurnProgressStatus {
  switch (approvalStatus) {
    case "approved":
    case "executing":
    case "executed":
      return "approved";
    case "rejected":
      return "not_approved";
    case "expired":
      return "approval_expired";
    case "failed":
      return "failed";
    case "pending":
      return "awaiting_approval";
    default:
      // The record could not be read (404, or 403 as a fallback), so the card claims no outcome.
      return "unknown";
  }
}

function finalOutcomeState(status: TurnProgressStatus): ObservedStepState {
  if (status === "completed" || status === "approved" || status === "handed_to_person") {
    return "done";
  }
  if (status === "awaiting_approval") return "awaiting";
  if (status === "blocked" || status === "not_approved") return "blocked";
  // failed and unknown mean we did not observe a platform decision at all.
  return "error";
}

/**
 * "Action policy" is the intent-level allow/deny. It is not the final verdict:
 * an output guardrail can still block a reply the policy allowed. On the
 * input-blocked path the API stops before any action policy runs, so we say so
 * instead of showing the placeholder decision it puts in the response.
 */
function actionPolicyStep(card: TurnProgressCard, terminal: boolean): ObservedStep {
  const label = "Action policy";
  if (card.outcome === "input_blocked") {
    return { label, detail: "not evaluated", state: "skipped" };
  }
  if (card.policyDecision) {
    return {
      label,
      detail: card.policyDecision,
      state: card.policyDecision === "deny" ? "blocked" : "done",
    };
  }
  return { label, detail: terminal ? "unknown" : "waiting", state: "pending" };
}

/**
 * "none" is a claim that the server ran no tool, so we only say it when the
 * response told us the outcome. A failed or outcome-less turn shows "unknown".
 */
function toolActionStep(card: TurnProgressCard, terminal: boolean): ObservedStep {
  const label = "Tool action";
  if (!terminal) return { label, detail: "waiting", state: "pending" };
  const observed = card.apiReceived && card.outcome !== undefined;
  if (!observed) return { label, detail: "unknown", state: "error" };
  if (card.toolCalled) return { label, detail: card.toolCalled, state: "done" };
  return { label, detail: "none", state: "skipped" };
}

/** The outcome the API reported; a decided checkpoint also says how it ended. */
function finalOutcomeDetail(outcome: ChatOutcome, status: TurnProgressStatus): string {
  if (outcome === "approval_checkpoint" && status !== "awaiting_approval") {
    return `${OUTCOME_LABELS[outcome]}: ${progressStatusLabel(status).toLowerCase()}`;
  }
  // A newer API may send an outcome this build has no label for: show its name, never a blank.
  return OUTCOME_LABELS[outcome] ?? outcome;
}

export function observedSteps(card: TurnProgressCard): ObservedStep[] {
  const terminal = card.status !== "sending";
  const received = card.apiReceived;
  return [
    { label: "Query sent", detail: "yes", state: "done" },
    {
      label: "API received",
      detail: received ? "yes" : "waiting",
      state: received ? "done" : "pending",
    },
    actionPolicyStep(card, terminal),
    toolActionStep(card, terminal),
    {
      label: "Final outcome",
      detail: card.outcome
        ? finalOutcomeDetail(card.outcome, card.status)
        : terminal
          ? progressStatusLabel(card.status)
          : "waiting",
      state: !terminal ? "pending" : finalOutcomeState(card.status),
    },
  ];
}

export function truncateProgressQuery(query: string, maxChars: number): string {
  const normalized = query.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1)}…`;
}

const STAGE_LABELS: Record<StageName, string> = {
  guardrail: "Guardrails",
  classifier: "Intent classifier",
  policy: "Action policy",
  tool: "Tool",
  compose: "Reply composition",
};

export type WaterfallRow = {
  stage: StageName;
  label: string;
  status: "ok" | "blocked" | "skipped";
  durationMs: number | null;
  /** 0-100, relative to the slowest stage. Stages overlap, so this is not a timeline offset. */
  widthPct: number;
};

/** Bars are scaled to the slowest stage because the API measures stages separately, not as start offsets. */
export function buildWaterfall(telemetry: TurnTelemetryView): WaterfallRow[] {
  const order: StageName[] = ["guardrail", "classifier", "policy", "tool", "compose"];
  const slowest = Math.max(1, ...order.map((stage) => telemetry.stages[stage]?.durationMs ?? 0));
  return order.map((stage) => {
    const timing = telemetry.stages[stage] ?? { status: "skipped", durationMs: null };
    const duration = timing.durationMs;
    return {
      stage,
      label: STAGE_LABELS[stage],
      status: timing.status,
      durationMs: duration,
      widthPct: duration === null ? 0 : Math.max(3, Math.round((duration / slowest) * 100)),
    };
  });
}

export type LlmSummary = {
  calls: number;
  failed: number;
  tokensIn: number;
  tokensOut: number;
  totalMs: number;
};

export function summarizeLlmCalls(calls: LlmCallView[]): LlmSummary {
  return {
    calls: calls.length,
    failed: calls.filter((call) => call.status === "error").length,
    tokensIn: calls.reduce((sum, call) => sum + (call.tokensIn ?? 0), 0),
    tokensOut: calls.reduce((sum, call) => sum + (call.tokensOut ?? 0), 0),
    totalMs: calls.reduce((sum, call) => sum + call.durationMs, 0),
  };
}

export function formatMs(ms: number | null): string {
  if (ms === null) return "-";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`;
}

export function llmCallLabel(call: LlmCallView): string {
  const purpose = call.purpose === "classify" ? "Classify intent" : "Write reply";
  const model = call.model.startsWith("azure:") ? `${call.model.slice(6)} (Azure)` : call.model;
  return `${purpose} · ${model}`;
}
