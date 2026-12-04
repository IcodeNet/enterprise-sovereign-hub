import type { WriteRequest } from "./writes";
import type { ModelModeSummary } from "./model-mode";
/** Shapes shared by the chat page's hooks and components. No React in this file. */

import type { ChatOutcome } from "./turn-progress";

export type ToolResult = {
  title: string;
  rows: Array<{ label: string; value: string }>;
  /** A picture of the same figures as the rows (the API's ToolChart); the rows are its table view. */
  chart?: ToolChart;
  /** Where the figures came from (the API's Evidence); shown as the card's source line. */
  evidence?: ToolEvidence;
  /** The same facts side by side; shown in place of the rows when present. */
  table?: ToolTable;
};

/** The tool's own evidence for its rows (roadmap items 2 and 3). */
export type ToolEvidence = {
  tool: string;
  source: string;
  asOf: string;
  version: string;
  notes: string[];
};

export type ToolChart =
  | {
      kind: "bars";
      measure: string;
      bars: Array<{ label: string; value: number; display: string }>;
    }
  | {
      /** Two series side by side in each category (the API's ToolChart). */
      kind: "groupedBars";
      measure: string;
      categories: string[];
      series: Array<{ name: string; values: number[]; displays: string[] }>;
    };

/** Like-for-like facts in columns (the API's ToolTable). */
export type ToolTable = {
  columns: string[];
  rows: Array<{ label: string; cells: string[] }>;
};

export type Hint = { id: string; label: string; prompt: string };

export type Explanation = {
  summary: string;
  evidence: string[];
  source: { tool: string; generatedAt: string; traceId: string };
  /** The tool's own evidence (the API's Evidence, without the tool name). */
  data?: { source: string; asOf: string; version: string; notes: string[] };
  policy: { id: string; version: string };
};

export type Challenge = {
  path: string;
  method: string;
  traceId: string;
  reasonOptions: string[];
  requestedActionOptions: string[];
};

/** The consent card's content, sent by the API when a request needs the customer's consent. */
export type ConsentRequest = {
  type: "portfolio-spread";
  version: string;
  statement: string;
  riskProfiles: string[];
};

export type RiskProfile = "conservative" | "balanced" | "growth";

/** What the consent card sends back when the box is ticked and Continue pressed. */
export type GivenConsent = {
  type: "portfolio-spread";
  accepted: true;
  version: string;
  riskProfile: RiskProfile;
  includeIsa: boolean;
};

/** Consent as recorded by the API, shown in the observability pane. */
export type ConsentRecordView = {
  consentId: string;
  version: string;
  riskProfile: string;
  includeIsa: boolean;
  recordedAt: string;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  traceId?: string;
  /** The customer's thumbs up or down on this reply, once given. */
  feedback?: "up" | "down";
  /** Why a thumbs-down, when the customer said (roadmap 10). */
  feedbackReason?: FeedbackReason;
  toolCalled?: string | null;
  toolResult?: ToolResult | null;
  hints?: Hint[];
  explanation?: Explanation | null;
  challenge?: Challenge | null;
  consentRequest?: ConsentRequest | null;
  /** A write the customer asked for (giving notice): a card with a Confirm button. */
  writeRequest?: WriteRequest | null;
  /** An implicit goal, offered as a question under the reply (owner decision 2026-11-04). */
  goalSuggestion?: GoalSuggestion | null;
};

export type GoalSuggestion = { purpose: string; sentence: string };

export type StageName = "guardrail" | "classifier" | "policy" | "tool" | "compose";

export type StageTimingView = {
  status: "ok" | "blocked" | "skipped";
  durationMs: number | null;
};

/** One live-model request (metadata only; the API never sends prompts or replies here). */
export type LlmCallView = {
  purpose: "classify" | "compose";
  provider: "openai" | "azure" | "ollama";
  model: string;
  status: "ok" | "error";
  durationMs: number;
  attempts: number;
  tokensIn: number | null;
  tokensOut: number | null;
  confidence: number | null;
  error: string | null;
};

export type TurnTelemetryView = {
  latencyMs: number;
  stages: Record<StageName, StageTimingView>;
  llmCalls: LlmCallView[];
  consent?: ConsentRecordView | null;
};

export type RealtimeEvent = {
  type: string;
  customerId: string;
  traceId?: string;
  timestamp: string;
  message: string;
};

export type StreamStatus = "waiting" | "connected" | "retrying" | "auth-failed";

/** What POST /v1/chat sends back. Every field is optional because error bodies carry only `error`. */
export type ChatApiResponse = {
  reply?: string;
  error?: string;
  /** Error catalogue fields on a failed turn: the class and whether trying again can help. */
  errorClass?: string;
  retryable?: boolean;
  upstreamUnavailable?: boolean;
  traceId?: string;
  intent?: string;
  toolCalled?: string | null;
  toolResult?: ToolResult | null;
  hints?: Hint[];
  explanation?: Explanation;
  challenge?: Challenge;
  approvalId?: string;
  approvalStatus?: string;
  consentRequest?: ConsentRequest;
  writeRequest?: WriteRequest;
  goalSuggestion?: GoalSuggestion;
  goalAction?: "change" | "remove";
  policy?: { decision?: "allow" | "deny" };
  outcome?: ChatOutcome;
  modelMode?: ModelModeSummary;
  classifier?: string | null;
  telemetry?: TurnTelemetryView | null;
};

/** The thumbs-down reasons, as the API accepts them, with the customer's wording. */
export const FEEDBACK_REASONS = [
  { value: "wrong_figure", label: "A figure looks wrong" },
  { value: "not_answered", label: "It didn't answer my question" },
  { value: "unclear", label: "Hard to understand" },
  { value: "other", label: "Something else" },
] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number]["value"];
