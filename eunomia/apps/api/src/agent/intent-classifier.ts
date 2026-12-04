import type { ToolContext } from "@eunomia/tools";
import { abortableSleep, retryAfterMs } from "../shared/retry.js";
import { readUsage, type LlmCall, type TokenUsage } from "./llm-call.js";
import { availableOnlineModels, buildRequest, type OnlineModelOption } from "./online-composer.js";
import { installationRouter, type RouterAdapter } from "./intent-router.js";
import { savingsRouter } from "../domain/routers/savings.js";

/**
 * The savings rules moved to their router adapter (fix 5); these names stay
 * importable from here for the code and tests that used them.
 */
export {
  CLASSIFY_PROMPT_VERSION,
  CLASSIFY_SYSTEM_PROMPT,
  LIMIT_ASKED,
  OWN_RATE_QUESTION,
  PERSONAL_CUE,
  RuleBasedIntentClassifier,
} from "../domain/routers/savings.js";

export type Intent =
  | "about"
  | "advice"
  | "balance"
  | "coverage"
  | "products"
  | "faq"
  | "simulation"
  | "portfolio"
  /** The customer's own record on the platform's system, named by the domain pack (docs/platform-tools.md). */
  | "record"
  /** A change on the platform's system, confirmed by the customer on a card (domain/writes.ts). */
  | "write"
  | "unknown";

export type ClassifierDegradationReason = "primary_failed" | "circuit_open";

export interface ClassifierProviderUsage {
  primaryConfigured: boolean;
  primaryAttempted: boolean;
  primaryAttempts: number;
  fallbackUsed: boolean;
  fallbackReason: ClassifierDegradationReason | null;
  circuitOpen: boolean;
}

export interface IntentClassification {
  intent: Intent;
  classifier: string;
  degradationReason: ClassifierDegradationReason | null;
  providerUsage: ClassifierProviderUsage;
  /** 0..1. Regex confidence is a heuristic; a model's is what it reported. */
  confidence?: number;
  /** Model that produced the answer, when a model did. */
  model?: string;
  /** Rungs tried, weakest first: "rule", then model ids. */
  ladder?: string[];
  /** One entry per live-model request, for telemetry. */
  llmCalls?: LlmCall[];
  /** Several rules matched: the intents it could be, so the customer can be asked which (roadmap 4). */
  candidates?: Intent[];
  usage?: TokenUsage;
  /** For a "record" turn: which of the domain's record tools the message asked for. */
  recordTool?: string;
  /** For a "write" turn: which of the domain's writes the message asked for. */
  write?: string;
}

const DEFAULT_CLASSIFIER_TIMEOUT_MS = 4_000;
const DEFAULT_CLASSIFIER_MAX_RETRIES = 1;
const DEFAULT_CLASSIFIER_RETRY_BASE_DELAY_MS = 200;
const DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 3;
const DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS = 30_000;

const MIN_CLASSIFIER_TIMEOUT_MS = 1;
const MAX_CLASSIFIER_TIMEOUT_MS = 30_000;
const MIN_CLASSIFIER_RETRY_BASE_DELAY_MS = 1;
const MAX_CLASSIFIER_RETRY_BASE_DELAY_MS = 5_000;
const MAX_CLASSIFIER_RETRIES = 3;
const MIN_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 1;
const MAX_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 20;
const MIN_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS = 1;
const MAX_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS = 300_000;

interface ClassifierCircuitState {
  consecutiveFailures: number;
  openedAtMs: number | null;
}

const classifierCircuitState: ClassifierCircuitState = {
  consecutiveFailures: 0,
  openedAtMs: null,
};

class ClassifierHttpError extends Error {
  public constructor(
    public readonly status: number,
    bodySnippet: string,
    /** From the provider's Retry-After; null when it did not say. */
    public readonly waitMs: number | null = null,
  ) {
    super(`classifier request failed (${status}): ${bodySnippet}`);
    this.name = "ClassifierHttpError";
  }
}

/**
 * The longest Retry-After the classifier waits out inside a turn. A provider
 * asking for longer is not waited for: the next model on the ladder is
 * tried at once, then the rule-based classifier.
 */
export const MAX_CLASSIFIER_RETRY_AFTER_MS = 2_000;

export interface IntentClassifier {
  classify(message: string, ctx: ToolContext): Promise<IntentClassification>;
}

/** What the classifier sent, for the trace. */
function classifyPrompt(
  message: string,
  router: RouterAdapter,
): Array<{ role: string; content: string }> {
  return [
    { role: "system", content: router.modelPrompt },
    { role: "user", content: message },
  ];
}

/**
 * Local models often wrap the JSON in a Markdown code fence (```json ...```)
 * even when told "JSON only"; seen from gemma4 on 2026-11-06. Only the fence
 * is removed: what is inside must still be the whole answer, and valid JSON.
 */
export function withoutCodeFence(content: string): string {
  const fenced = content.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1] ?? content;
}

class ClassifierRetryExhaustedError extends Error {
  public constructor(
    public readonly attempts: number,
    cause: unknown,
  ) {
    super(`classifier failed after ${attempts} attempt(s)`, { cause });
    this.name = "ClassifierRetryExhaustedError";
  }
}

export class ModelIntentClassifier {
  public constructor(
    public readonly option: OnlineModelOption,
    /** Whose prompt and intents: the installation's router adapter. */
    public readonly router: RouterAdapter = savingsRouter,
  ) {}

  public async classify(
    message: string,
    options?: { signal?: AbortSignal },
  ): Promise<IntentClassification> {
    const request = buildRequest(this.option.id, process.env);
    const response = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify({
        ...(request.bodyModel ? { model: request.bodyModel } : {}),
        ...request.bodyExtras,
        ...(request.reasoning ? {} : { temperature: 0 }),
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: this.router.modelPrompt,
          },
          { role: "user", content: message },
        ],
      }),
      signal: options?.signal,
    });

    if (response.ok === false) {
      const text = await response.text();
      throw new ClassifierHttpError(
        response.status,
        truncateErrorBody(text),
        retryAfterMs(response.headers.get("retry-after")),
      );
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(withoutCodeFence(content)) as {
      intent?: string;
      confidence?: unknown;
    };
    const intent = parsed.intent;
    if (typeof intent !== "string" || !this.router.modelIntents.includes(intent as Intent)) {
      throw new Error("classifier returned invalid intent");
    }
    // A model that omits confidence is treated as certain, so only an explicit low score escalates.
    const confidence =
      typeof parsed.confidence === "number" && parsed.confidence >= 0 && parsed.confidence <= 1
        ? parsed.confidence
        : 1;

    return {
      intent: intent as Intent,
      classifier: this.option.provider,
      model: this.option.id,
      confidence,
      usage: readUsage(body),
      degradationReason: null,
      providerUsage: {
        primaryConfigured: true,
        primaryAttempted: true,
        primaryAttempts: 1,
        fallbackUsed: false,
        fallbackReason: null,
        circuitOpen: false,
      },
    };
  }
}

async function classifyWithRetryAndTimeout(
  primary: ModelIntentClassifier,
  message: string,
  /** The turn's deadline: once it aborts, the call in flight is cancelled and no retry starts. */
  turnSignal?: AbortSignal,
): Promise<IntentClassification> {
  const timeoutMs = parseBoundedInteger(
    process.env.EUNOMIA_CLASSIFIER_TIMEOUT_MS,
    DEFAULT_CLASSIFIER_TIMEOUT_MS,
    MIN_CLASSIFIER_TIMEOUT_MS,
    MAX_CLASSIFIER_TIMEOUT_MS,
  );
  const maxRetries = parseBoundedInteger(
    process.env.EUNOMIA_CLASSIFIER_MAX_RETRIES,
    DEFAULT_CLASSIFIER_MAX_RETRIES,
    0,
    MAX_CLASSIFIER_RETRIES,
  );
  const retryBaseDelayMs = parseBoundedInteger(
    process.env.EUNOMIA_CLASSIFIER_RETRY_BASE_DELAY_MS,
    DEFAULT_CLASSIFIER_RETRY_BASE_DELAY_MS,
    MIN_CLASSIFIER_RETRY_BASE_DELAY_MS,
    MAX_CLASSIFIER_RETRY_BASE_DELAY_MS,
  );

  let lastError: unknown = null;
  let attemptsMade = 0;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (turnSignal?.aborted) throw turnSignal.reason;
    attemptsMade = attempt + 1;
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => {
      controller.abort("classifier timeout");
    }, timeoutMs);
    const onTurnDeadline = () => controller.abort(turnSignal?.reason);
    turnSignal?.addEventListener("abort", onTurnDeadline, { once: true });

    try {
      const classified = await primary.classify(message, { signal: controller.signal });
      return {
        ...classified,
        providerUsage: {
          ...classified.providerUsage,
          primaryAttempts: attempt + 1,
        },
      };
    } catch (error) {
      const normalizedError = normalizeClassifierError(error, controller.signal, timeoutMs);
      lastError = normalizedError;
      if (isRetryableClassifierError(normalizedError) === false || attempt >= maxRetries) {
        break;
      }

      // The provider said how long: wait that, if the turn can afford it; else try the next model.
      const asked = normalizedError instanceof ClassifierHttpError ? normalizedError.waitMs : null;
      if (asked !== null && asked > MAX_CLASSIFIER_RETRY_AFTER_MS) break;
      // Jittered, so many turns failing together do not retry in step.
      const backoffMs =
        asked ?? Math.round(retryBaseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5));
      // The turn's deadline ends the wait: no retry is started after it.
      await abortableSleep(backoffMs, turnSignal);
    } finally {
      clearTimeout(timeoutHandle);
      turnSignal?.removeEventListener("abort", onTurnDeadline);
    }
  }

  throw new ClassifierRetryExhaustedError(attemptsMade, lastError);
}

function parseBoundedInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === "" || !/^\d+$/.test(value)) {
    return fallback;
  }

  const parsed = Number(value);
  if (Number.isSafeInteger(parsed) === false || parsed < min || parsed > max) {
    return fallback;
  }

  return parsed;
}

function normalizeClassifierError(error: unknown, signal: AbortSignal, timeoutMs: number): unknown {
  return signal.aborted
    ? new Error(`classifier request timed out after ${timeoutMs}ms`, {
        cause: error,
      })
    : error;
}

function truncateErrorBody(text: string): string {
  const compact = text.trim().replace(/\s+/g, " ");
  return compact.length <= 280 ? compact : `${compact.slice(0, 280)}...`;
}

function isRetryableClassifierError(error: unknown): boolean {
  if (error instanceof ClassifierHttpError) {
    return (
      error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500
    );
  }

  if (error instanceof Error === false) {
    return false;
  }

  const message = error.message.toLowerCase();
  if (error.name === "AbortError" || message.includes("aborted")) {
    return true;
  }

  if (message.includes("timed out")) {
    return true;
  }

  return (
    message.includes("network") ||
    message.includes("fetch") ||
    message.includes("econn") ||
    message.includes("eai_again")
  );
}

const DEFAULT_MIN_CONFIDENCE = 0.8;

function readMinConfidence(): number {
  const parsed = Number(process.env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE);
  return process.env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE === undefined ||
    process.env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE === "" ||
    Number.isNaN(parsed) ||
    parsed < 0 ||
    parsed > 1
    ? DEFAULT_MIN_CONFIDENCE
    : parsed;
}

/**
 * Model rungs, weakest first. EUNOMIA_CLASSIFIER_LADDER lists model ids explicitly
 * (e.g. "gpt-4o-mini,azure:my-mini,gpt-4o"); otherwise every model that has
 * credentials is used in the order the pill lists them. EUNOMIA_PRIMARY_CLASSIFIER=rule
 * turns the model rungs off; EUNOMIA_PRIMARY_MODEL (legacy) pins a single OpenAI rung.
 */
export function classifierLadder(env: NodeJS.ProcessEnv = process.env): OnlineModelOption[] {
  if (env.EUNOMIA_PRIMARY_CLASSIFIER === "rule") return [];
  const available = availableOnlineModels(env);
  const explicit = (env.EUNOMIA_CLASSIFIER_LADDER ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (explicit.length > 0) {
    return explicit.flatMap((id) => available.filter((option) => option.id === id));
  }
  const pinned = env.EUNOMIA_PRIMARY_MODEL;
  if (pinned !== undefined && pinned !== "") {
    return (env.OPENAI_API_KEY ?? "") === ""
      ? []
      : [{ id: pinned, label: pinned, provider: "openai" }];
  }
  // Local models compose replies when picked, but stay off the classifier ladder unless listed:
  // a slow local rung on every ambiguous message would cost seconds per turn.
  return available.filter((option) => option.provider !== "ollama");
}

function readClassifierCircuitBreakerConfig(): {
  failureThreshold: number;
  resetMs: number;
} {
  return {
    failureThreshold: parseBoundedInteger(
      process.env.EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      MIN_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      MAX_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    ),
    resetMs: parseBoundedInteger(
      process.env.EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS,
      DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS,
      MIN_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS,
      MAX_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS,
    ),
  };
}

function isClassifierCircuitOpen(nowMs: number, resetMs: number): boolean {
  if (classifierCircuitState.openedAtMs === null) {
    return false;
  }

  const elapsedMs = nowMs - classifierCircuitState.openedAtMs;
  if (elapsedMs < resetMs) {
    return true;
  }

  classifierCircuitState.consecutiveFailures = 0;
  classifierCircuitState.openedAtMs = null;
  return false;
}

function recordClassifierPrimaryFailure(nowMs: number, failureThreshold: number): void {
  classifierCircuitState.consecutiveFailures += 1;
  if (classifierCircuitState.consecutiveFailures >= failureThreshold) {
    classifierCircuitState.openedAtMs = nowMs;
  }
}

function recordClassifierPrimarySuccess(): void {
  classifierCircuitState.consecutiveFailures = 0;
  classifierCircuitState.openedAtMs = null;
}

/**
 * The clock the classifier's circuit breaker reads. Tests replace it so the
 * reset window moves only when they say so: with real time, a 1 ms window
 * could pass between two calls on a busy machine and make tests flaky.
 */
let classifierClock: { now(): number } = Date;

export function setIntentClassifierClockForTests(clock: { now(): number } = Date): void {
  classifierClock = clock;
}

export function resetIntentClassifierCircuitForTests(): void {
  recordClassifierPrimarySuccess();
}

export async function classifyIntent(
  message: string,
  _ctx: ToolContext,
  /**
   * `allowModels: false` keeps the turn free of live model calls, whatever
   * keys are configured; `"free"` allows only the free (local) rungs, for a
   * turn that may use live models but not paid ones.
   */
  options: {
    allowModels?: boolean | "free";
    signal?: AbortSignal;
    /** Whose rules and prompt (fix 5); the installation's own when not given. */
    router?: RouterAdapter;
  } = {},
): Promise<IntentClassification> {
  const router = options.router ?? installationRouter();
  const ruleResult = await router.rules.classify(message, _ctx);
  const ladder = options.allowModels === false ? [] : classifierLadder();
  const rungs =
    options.allowModels === "free" ? ladder.filter((o) => o.provider === "ollama") : ladder;
  const minConfidence = readMinConfidence();
  const configured = rungs.length > 0;
  const usage = (over: Partial<ClassifierProviderUsage>): ClassifierProviderUsage => ({
    primaryConfigured: configured,
    primaryAttempted: false,
    primaryAttempts: 0,
    fallbackUsed: false,
    fallbackReason: null,
    circuitOpen: false,
    ...over,
  });

  // Rung 0: regex is free, so a confident match never reaches a model, and nor does an advice request.
  if (
    configured === false ||
    ruleResult.intent === "advice" ||
    (ruleResult.confidence ?? 0) >= minConfidence
  ) {
    return { ...ruleResult, providerUsage: usage({}), ladder: ["rule"] };
  }

  const { failureThreshold, resetMs } = readClassifierCircuitBreakerConfig();
  if (isClassifierCircuitOpen(classifierClock.now(), resetMs)) {
    return {
      ...ruleResult,
      degradationReason: "circuit_open",
      providerUsage: usage({
        fallbackUsed: true,
        fallbackReason: "circuit_open",
        circuitOpen: true,
      }),
      ladder: ["rule"],
    };
  }

  const tried = ["rule"];
  const llmCalls: LlmCall[] = [];
  let attempts = 0;
  let best: IntentClassification | null = null;
  let anySucceeded = false;
  for (const option of rungs) {
    tried.push(option.id);
    const startedAt = Date.now();
    const call = {
      purpose: "classify" as const,
      provider: option.provider,
      model: option.id,
      durationMs: 0,
    };
    try {
      const classified = await classifyWithRetryAndTimeout(
        new ModelIntentClassifier(option, router),
        message,
        options.signal,
      );
      attempts += classified.providerUsage.primaryAttempts;
      anySucceeded = true;
      best = classified;
      llmCalls.push({
        ...call,
        status: "ok",
        durationMs: Date.now() - startedAt,
        attempts: classified.providerUsage.primaryAttempts,
        tokensIn: classified.usage?.tokensIn ?? null,
        tokensOut: classified.usage?.tokensOut ?? null,
        confidence: classified.confidence ?? null,
        error: null,
        // The parsed answer: the classifier keeps the model's JSON only as intent and confidence.
        exchange: {
          prompt: classifyPrompt(message, router),
          reply: JSON.stringify({ intent: classified.intent, confidence: classified.confidence }),
        },
      });
      if ((classified.confidence ?? 0) >= minConfidence) break;
    } catch (error) {
      const made = error instanceof ClassifierRetryExhaustedError ? error.attempts : 1;
      attempts += made;
      llmCalls.push({
        ...call,
        status: "error",
        durationMs: Date.now() - startedAt,
        attempts: made,
        tokensIn: null,
        tokensOut: null,
        confidence: null,
        error: describeCallError(error),
        exchange: { prompt: classifyPrompt(message, router), reply: null },
      });
    }
  }

  if (best !== null) {
    recordClassifierPrimarySuccess();
    return {
      ...best,
      ladder: tried,
      llmCalls,
      providerUsage: usage({ primaryAttempted: true, primaryAttempts: attempts }),
    };
  }

  if (anySucceeded === false) {
    recordClassifierPrimaryFailure(classifierClock.now(), failureThreshold);
  }
  return {
    ...ruleResult,
    degradationReason: "primary_failed",
    ladder: tried,
    llmCalls,
    providerUsage: usage({
      primaryAttempted: true,
      primaryAttempts: attempts,
      fallbackUsed: true,
      fallbackReason: "primary_failed",
    }),
  };
}

/** Error class only (never the provider's response body), so telemetry stays free of content. */
function describeCallError(error: unknown): string {
  const cause = error instanceof ClassifierRetryExhaustedError ? error.cause : error;
  if (cause instanceof ClassifierHttpError) return `http_${cause.status}`;
  const message = cause instanceof Error ? cause.message.toLowerCase() : "";
  return message.includes("timed out") ? "timeout" : "request_failed";
}

/**
 * A follow-up that only makes sense after the turn before (roadmap 11c):
 * "and before?", "what about the notice one?", "no, I meant the notice
 * account". Read alone it is not understood; after a lookup it continues
 * that lookup. Short, and opening with a joining word or a correction.
 */
const FOLLOW_UP =
  /^\s*(?:and|what about|how about|no,?\s+i meant|i meant|actually|sorry,?\s+i meant)\b/i;
const FOLLOW_UP_INTENTS = new Set<Intent>(["balance", "coverage", "products", "faq"]);

/** A short message that continues the turn before ("and before?", "sorry, I meant Harborview"). */
export function isFollowUp(message: string): boolean {
  return FOLLOW_UP.test(message) && message.trim().split(/\s+/).length <= 10;
}

/**
 * The previous turn's intent when this message is a follow-up the
 * classifier could not place on its own; otherwise null, and the
 * classification stands. Never overrides a message the classifier did
 * place, and never carries over a refusal, advice or an action.
 */
export function followUpIntent(
  message: string,
  classified: Pick<IntentClassification, "intent" | "candidates">,
  previousIntent: string | undefined,
): Intent | null {
  if (classified.intent !== "unknown" || (classified.candidates?.length ?? 0) > 0) return null;
  if (!previousIntent || !FOLLOW_UP_INTENTS.has(previousIntent as Intent)) return null;
  if (!isFollowUp(message)) return null;
  return previousIntent as Intent;
}
