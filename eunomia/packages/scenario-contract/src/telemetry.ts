/**
 * The telemetry contract: the published standard names for AI spans (the
 * OpenTelemetry GenAI semantic conventions), pinned to one version, and the
 * attributes a telemetry widget reads. A span is one timed step of a turn in
 * a trace; an attribute is a named value on a span.
 *
 * The conventions are still marked "Development" (they may change), so one
 * version is pinned here and raised on purpose, never followed silently.
 * docs/scenario-player-contract.md, part 2, says why this version, what
 * Eunomia sends today and what is missing. Nothing uses these values yet.
 */

/**
 * The pinned release of the OpenTelemetry semantic conventions: v1.41.0, the
 * last release of the main conventions repository that still held the GenAI
 * conventions. From the next release on they moved to their own repository
 * (open-telemetry/semantic-conventions-genai).
 */
export const GENAI_CONVENTIONS = {
  version: "1.41.0",
  repository: "https://github.com/open-telemetry/semantic-conventions",
  spans:
    "https://github.com/open-telemetry/semantic-conventions/blob/v1.41.0/docs/gen-ai/gen-ai-spans.md",
  agentSpans:
    "https://github.com/open-telemetry/semantic-conventions/blob/v1.41.0/docs/gen-ai/gen-ai-agent-spans.md",
} as const;

/**
 * The attributes a telemetry widget reads from a turn's spans, each with
 * what it means. The widget shows nothing it cannot find here or in the
 * trace export, so an assistant that sends these is enough to be shown.
 */
export const WIDGET_ATTRIBUTES = {
  "gen_ai.operation.name":
    'What the span did: "invoke_agent" for the whole turn, "chat" for a model request, "execute_tool" for a tool call.',
  "gen_ai.agent.name": "The assistant's name, as the client calls it.",
  "gen_ai.conversation.id": "The conversation the turn belongs to, so turns can be grouped.",
  "gen_ai.provider.name": "Who ran the model (for example openai or azure.ai.openai).",
  "gen_ai.request.model": "The model asked for.",
  "gen_ai.response.model": "The model that actually answered.",
  "gen_ai.usage.input_tokens": "Tokens sent to the model (a token is a piece of a word).",
  "gen_ai.usage.output_tokens": "Tokens the model wrote back.",
  "gen_ai.tool.name": "The tool called, on a tool call span.",
  "error.type": "Why a span failed, when it failed (a stable, not GenAI, attribute).",
} as const;
export type WidgetAttribute = keyof typeof WIDGET_ATTRIBUTES;

/** Where a telemetry widget reads spans from: Eunomia serves none of its own. */
export type SpanSource =
  /** Langfuse's public API, which keeps the spans Eunomia sends it. */
  | { kind: "langfuse"; host: string }
  /** An OpenTelemetry collector (a service that receives spans and passes them on) or a store behind it. */
  | { kind: "otel-collector"; endpoint: string };
