/**
 * One live-model request made during a turn. The prompt and reply travel in
 * `exchange` for Langfuse only (masked there before export); the local trace
 * store strips it (trace/service.ts), so its file keeps metadata only.
 */
export interface LlmCall {
  purpose: "classify" | "compose";
  provider: "openai" | "azure" | "ollama";
  model: string;
  status: "ok" | "error";
  durationMs: number;
  /** HTTP attempts made, including retries. */
  attempts: number;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Classifier rungs report how sure the model was. */
  confidence: number | null;
  error: string | null;
  /** The messages sent and the reply received, for the trace; null reply when the call failed. */
  exchange?: { prompt: Array<{ role: string; content: string }>; reply: string | null };
}

export interface TokenUsage {
  tokensIn: number | null;
  tokensOut: number | null;
}

const num = (value: unknown) => (typeof value === "number" ? value : null);

export function readUsage(body: unknown): TokenUsage {
  const usage = (body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } })
    ?.usage;
  return { tokensIn: num(usage?.prompt_tokens), tokensOut: num(usage?.completion_tokens) };
}
