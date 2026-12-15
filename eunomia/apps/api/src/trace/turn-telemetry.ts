/**
 * The tracing port for one turn. Routes and the pipeline only see this
 * interface; the Langfuse SDK sits behind it (langfuse-telemetry.ts), so the
 * turn code never imports a vendor package and tests run with no exporter.
 *
 * Shape of a turn in a trace:
 *   chat-turn (root: session, customer, environment, masked message and reply)
 *     01 screen-input ... 10 serve-reply (one span per step, masked input and output)
 *       classify:model / compose:model (a generation for each live-model request)
 */
import type { TurnRecordRef } from "../shared/turn-facts.js";
import type { VerifierVerdict } from "@eunomia/pipeline";
import type { LlmCall } from "../agent/llm-call.js";

export interface TurnTraceStart {
  /** The turn's trace id (a UUID); the Langfuse trace id is the same value without dashes. */
  traceId: string;
  /** The conversation this turn belongs to: Langfuse groups turns by it as a session. */
  sessionId: string;
  customerId: string;
  channel: "chat" | "inbound";
  /** The turn's place in its conversation, shown as a "turn-01" tag. */
  turnNumber?: number;
  /** The customer's message as chat messages ([{ role: "user", content }]); masked before it leaves the process. */
  input: Array<{ role: "user"; content: string }>;
  /** The customer's goal in force for this turn; null when none is saved. */
  goal?: TurnRecordRef | null;
  /** The developer view's experiment the turn is recorded to (roadmap 15a), as an "experiment:<id>" tag. */
  experimentId?: string;
}

export interface TurnRootSpan {
  /** What the turn answered with, and the facts used to filter traces (intent, outcome, tool). */
  finish(output: unknown, metadata: Record<string, string>): void;
}

export interface StepSpanInfo {
  id: string;
  /** 1-based position in the pipeline, shown as 01, 02, ... */
  position: number;
  /** The context the step received; masked and trimmed before export. */
  input: unknown;
}

export interface TurnTelemetry {
  /** Runs one turn inside its root span. Telemetry failures never fail the turn. */
  inTurn<T>(start: TurnTraceStart, fn: (root: TurnRootSpan) => Promise<T>): Promise<T>;
  /** Wraps one pipeline step (the runner's aroundStep hook). */
  aroundStep(step: StepSpanInfo, run: () => Promise<unknown>): Promise<unknown>;
  /** Sends anything still buffered; called on shutdown. */
  flush(): Promise<void>;
}

const NOOP_ROOT: TurnRootSpan = { finish: () => undefined };

/** Used when Langfuse is not configured, and in tests. */
export const noopTurnTelemetry: TurnTelemetry = {
  inTurn: (_start, fn) => fn(NOOP_ROOT),
  aroundStep: (_step, run) => run(),
  flush: async () => undefined,
};

/** "06 run-tool": the number keeps steps in run order when a trace view sorts by name. */
export function stepSpanName(position: number, id: string): string {
  return `${String(position).padStart(2, "0")} ${id}`;
}

/** A step result's model calls, so each can become a generation under the step that made it. */
export function llmCallsOf(result: unknown): LlmCall[] {
  const records = (result as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) return [];
  return records
    .filter(
      (record): record is { kind: "llm_call"; call: LlmCall } =>
        (record as { kind?: unknown })?.kind === "llm_call",
    )
    .map((record) => record.call);
}

/** A step result's verifier verdicts, so each can become an evaluator under the step that ran it. */
export function verdictsOf(result: unknown): Array<{ verdict: VerifierVerdict; reply: string }> {
  const records = (result as { records?: unknown } | null)?.records;
  if (!Array.isArray(records)) return [];
  return records.filter(
    (record): record is { kind: "verifier"; verdict: VerifierVerdict; reply: string } =>
      (record as { kind?: unknown })?.kind === "verifier",
  );
}

/**
 * What a step changed, rather than the whole context again: the fields whose
 * value is new after the step, plus how it ended. Keeps spans small and shows
 * at a glance what each step produced.
 */
export function stepOutput(input: unknown, result: unknown): unknown {
  if (result === null || typeof result !== "object") return result;
  const { kind, reason, ctx, reply } = result as {
    kind?: unknown;
    reason?: unknown;
    ctx?: unknown;
    reply?: unknown;
  };
  const before = (input ?? {}) as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  if (ctx && typeof ctx === "object") {
    for (const [key, value] of Object.entries(ctx as Record<string, unknown>)) {
      if (!NOT_TRACED.has(key) && before[key] !== value) changed[key] = value;
    }
  }
  return {
    kind,
    ...(reason === undefined ? {} : { reason }),
    ...(Object.keys(changed).length > 0 ? { changed } : {}),
    ...(reply === undefined ? {} : { reply }),
  };
}

/** Context fields left off step spans: the deadline signal and the channel wiring are noise. */
const NOT_TRACED = new Set(["signal", "channel"]);

/** The context fields worth showing on a step span. */
export function stepInput(ctx: unknown): unknown {
  if (ctx === null || typeof ctx !== "object") return ctx;
  return Object.fromEntries(
    Object.entries(ctx as Record<string, unknown>).filter(([key]) => !NOT_TRACED.has(key)),
  );
}
