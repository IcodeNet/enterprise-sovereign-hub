import { randomBytes } from "node:crypto";
import { HttpStatusError, retryAfterMs, withRetry, type RetryOptions } from "../shared/retry.js";
import type { TraceRecord } from "./store.js";

/** Where finished turns are mirrored for observability. Must never throw into a chat turn. */
export interface TraceSink {
  publish(record: TraceRecord): void;
}

/**
 * The technical names on every trace never carry a brand. The product was
 * renamed once already, and each platform may give the assistant its own
 * name, so a branded trace name would break Langfuse filters, dashboards and
 * report configs on every rename. The assistant's name is recorded as data
 * (gen_ai.agent.name) instead. "chat-turn" is also the default turn name the
 * langfuse-reporter looks for, so it works with no extra setup.
 */
export const TURN_TRACE_NAME = "chat-turn";
const INSTRUMENTATION_SCOPE = "langfuse-sink";

export interface TraceIdentity {
  /** OpenTelemetry service.name, set with the standard OTEL_SERVICE_NAME variable. */
  serviceName: string;
  /** The assistant's display name; one per process until tenants have their own config. */
  agentName: string;
}

export const DEFAULT_TRACE_IDENTITY: TraceIdentity = {
  serviceName: "agent-api",
  agentName: "Eunomia",
};

export function traceIdentityFromEnv(env: NodeJS.ProcessEnv): TraceIdentity {
  return {
    serviceName: env.OTEL_SERVICE_NAME || DEFAULT_TRACE_IDENTITY.serviceName,
    agentName: env.EUNOMIA_ASSISTANT_NAME || DEFAULT_TRACE_IDENTITY.agentName,
  };
}

export interface LangfuseConfig {
  host: string;
  publicKey: string;
  secretKey: string;
  identity: TraceIdentity;
}

type FetchLike = (
  url: string,
  init: RequestInit,
) => Promise<{ ok: boolean; status: number; headers?: Pick<Headers, "get"> }>;

/** One Langfuse request may take this long; then it is retried (shared/retry.ts). */
export const LANGFUSE_ATTEMPT_TIMEOUT_MS = 5_000;

/** Reads LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY; returns null so Langfuse stays strictly opt-in. */
export function langfuseConfigFromEnv(env: NodeJS.ProcessEnv): LangfuseConfig | null {
  const {
    LANGFUSE_HOST: host,
    LANGFUSE_PUBLIC_KEY: publicKey,
    LANGFUSE_SECRET_KEY: secretKey,
  } = env;
  if (!host || !publicKey || !secretKey) return null;
  return {
    host: host.replace(/\/+$/, ""),
    publicKey,
    secretKey,
    identity: traceIdentityFromEnv(env),
  };
}

/**
 * Mirrors each turn to Langfuse v4: one OpenTelemetry span per turn, one child generation span per live-model request, plus two scores.
 * Only metadata is sent - never the customer's message or Eunomia's reply text.
 */
export class LangfuseSink implements TraceSink {
  public constructor(
    private readonly config: LangfuseConfig,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly onError: (error: unknown) => void = () => undefined,
    /**
     * `spans: false` when live spans come from the SDK (langfuse-telemetry.ts):
     * then only the scores are sent, so a trace never gets a second root.
     */
    private readonly options: { spans: boolean } = { spans: true },
    /** How a failed send is retried; tests pass a sleep that does not wait. */
    private readonly retry: RetryOptions = { attempts: 3, baseDelayMs: 500 },
  ) {}

  public publish(record: TraceRecord): void {
    this.send(record).catch(this.onError);
  }

  private async send(record: TraceRecord): Promise<void> {
    if (this.options.spans) {
      await this.post("/api/public/otel/v1/traces", buildOtlpTrace(record, this.config.identity), {
        "x-langfuse-ingestion-version": "4",
      });
    }
    for (const score of buildScores(record)) {
      await this.post("/api/public/scores", score);
    }
  }

  private async post(path: string, body: unknown, extraHeaders: Record<string, string> = {}) {
    const auth = Buffer.from(`${this.config.publicKey}:${this.config.secretKey}`).toString(
      "base64",
    );
    // Sent after the reply, so a few seconds of retrying never slow a turn.
    await withRetry(async () => {
      const response = await this.fetchImpl(`${this.config.host}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Basic ${auth}`,
          ...extraHeaders,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(LANGFUSE_ATTEMPT_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new HttpStatusError(
          `Langfuse ${path} failed with HTTP ${response.status}`,
          response.status,
          retryAfterMs(response.headers?.get("retry-after")),
        );
      }
    }, this.retry);
  }
}

/** OpenTelemetry trace ids are 32 hex characters, which is a UUID without its dashes. */
export function toOtelTraceId(traceId: string): string {
  return traceId.replaceAll("-", "").toLowerCase();
}

const str = (key: string, value: string) => ({ key, value: { stringValue: value } });

const toNano = (ms: number) => String(BigInt(ms) * 1_000_000n);

export function buildOtlpTrace(
  record: TraceRecord,
  identity: TraceIdentity = DEFAULT_TRACE_IDENTITY,
) {
  const endMs = Date.parse(record.createdAt);
  const attributes = [
    str("langfuse.trace.name", TURN_TRACE_NAME),
    str("langfuse.user.id", record.customerId),
    str("gen_ai.agent.name", identity.agentName),
    str("langfuse.trace.metadata.agentName", identity.agentName),
    {
      key: "langfuse.trace.tags",
      value: {
        arrayValue: { values: [{ stringValue: record.intent }, { stringValue: record.outcome }] },
      },
    },
    str("langfuse.trace.metadata.intent", record.intent),
    str("langfuse.trace.metadata.outcome", record.outcome),
    str("langfuse.trace.metadata.policyDecision", record.policyDecision ?? "none"),
    str("langfuse.trace.metadata.toolName", record.toolName ?? "none"),
    str("langfuse.trace.metadata.model", record.model ?? "none"),
    str("langfuse.trace.metadata.errorClass", record.errorClass ?? "none"),
    ...(record.consent
      ? [
          str("langfuse.trace.metadata.consentId", record.consent.consentId),
          str("langfuse.trace.metadata.consentVersion", record.consent.version),
          str("langfuse.trace.metadata.consentRiskProfile", record.consent.riskProfile),
          str("langfuse.trace.metadata.consentRecordedAt", record.consent.recordedAt),
        ]
      : []),
    // Which goal was in force, so an audit can tell what the answer was given against.
    str("langfuse.trace.metadata.goalId", record.goal?.goalId ?? "none"),
    str("langfuse.trace.metadata.goalVersion", record.goal ? String(record.goal.version) : "none"),
  ];

  const traceId = toOtelTraceId(record.traceId);
  const rootSpanId = randomBytes(8).toString("hex");
  const generations = (record.llmCalls ?? []).map((call, index, calls) => {
    // Calls ran back to back before the turn ended, so lay them out ending at the turn's end.
    const laterMs = calls.slice(index + 1).reduce((total, later) => total + later.durationMs, 0);
    const callEndMs = endMs - laterMs;
    const generationAttributes = [
      str("langfuse.observation.type", "generation"),
      str("langfuse.observation.model.name", call.model),
      str("langfuse.observation.metadata.purpose", call.purpose),
      str("langfuse.observation.metadata.provider", call.provider),
      str("langfuse.observation.metadata.attempts", String(call.attempts)),
      ...(call.confidence === null
        ? []
        : [str("langfuse.observation.metadata.confidence", String(call.confidence))]),
      ...(call.tokensIn === null && call.tokensOut === null
        ? []
        : [
            str(
              "langfuse.observation.usage_details",
              JSON.stringify({ input: call.tokensIn ?? 0, output: call.tokensOut ?? 0 }),
            ),
          ]),
      ...(call.status === "error"
        ? [
            str("langfuse.observation.level", "ERROR"),
            str("langfuse.observation.status_message", call.error ?? "failed"),
          ]
        : []),
    ];
    return {
      traceId,
      spanId: randomBytes(8).toString("hex"),
      parentSpanId: rootSpanId,
      name: `${call.purpose}:${call.model}`,
      kind: 3,
      startTimeUnixNano: toNano(callEndMs - call.durationMs),
      endTimeUnixNano: toNano(callEndMs),
      attributes: generationAttributes,
    };
  });

  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", identity.serviceName)] },
        scopeSpans: [
          {
            scope: { name: INSTRUMENTATION_SCOPE },
            spans: [
              {
                traceId,
                spanId: rootSpanId,
                name: record.toolName ?? record.intent,
                kind: 1,
                startTimeUnixNano: toNano(endMs - record.latencyMs),
                endTimeUnixNano: toNano(endMs),
                attributes,
              },
              ...generations,
            ],
          },
        ],
      },
    ],
  };
}

/** Scores are what evals compare across releases, so each turn carries its pass/fail signals. */
export function buildScores(record: TraceRecord) {
  const traceId = toOtelTraceId(record.traceId);
  return [
    {
      traceId,
      name: "reply_served",
      dataType: "BOOLEAN",
      value: record.outcome === "reply_served" ? 1 : 0,
    },
    {
      traceId,
      name: "policy_allowed",
      dataType: "BOOLEAN",
      value: record.policyDecision === "deny" ? 0 : 1,
    },
    /**
     * One boolean score per check of a model-written reply, named after the
     * check (e.g. "grounding-figures"). Langfuse's average of a boolean score
     * is its pass rate, which is what a quality alert watches (owner decision
     * 2026-11-04). Offline turns have no checks, so they never dilute the rate.
     */
    ...(record.replyChecks ?? []).map((check) => ({
      traceId,
      name: check.verifierId,
      dataType: "BOOLEAN",
      value: check.passed ? 1 : 0,
    })),
  ];
}
