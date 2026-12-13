/**
 * The Langfuse adapter for the TurnTelemetry port. Spans are created live
 * while the turn runs (not rebuilt afterwards), through the Langfuse SDK on
 * a private OpenTelemetry tracer provider, so nothing else in the process is
 * traced by accident and other OpenTelemetry users are not disturbed.
 *
 * - Session: every span of a turn carries the conversation id as
 *   langfuse.session.id, so Langfuse's Sessions view shows whole conversations.
 * - Environment: one value per deployment (dev, uat, evals, production, demo)
 *   from LANGFUSE_TRACING_ENVIRONMENT, so traces from different places never mix.
 * - Masking: every input, output and metadata field goes through
 *   maskTraceData before export.
 * - Trace id: the turn's own UUID without dashes, so the trace id shown in the
 *   app and in the audit log opens the same trace in Langfuse.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { context, ROOT_CONTEXT, trace } from "@opentelemetry/api";
import type { VerifierVerdict } from "@eunomia/pipeline";
import { setToolCallObserver, ToolContractError } from "@eunomia/tools/kit";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  RandomIdGenerator,
  type IdGenerator,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import {
  propagateAttributes,
  setLangfuseTracerProvider,
  startActiveObservation,
  startObservation,
} from "@langfuse/tracing";
import type { LlmCall } from "../agent/llm-call.js";
import { maskTraceData } from "./trace-mask.js";
import { turnVersions } from "./versions.js";
import { TURN_TRACE_NAME, toOtelTraceId, type LangfuseConfig } from "./langfuse-sink.js";
import {
  llmCallsOf,
  verdictsOf,
  stepInput,
  stepOutput,
  stepSpanName,
  type StepSpanInfo,
  type TurnRootSpan,
  type TurnTelemetry,
  type TurnTraceStart,
} from "./turn-telemetry.js";

/**
 * Gives the turn's root span the turn's own trace id, with no parent span.
 * Langfuse v4 reads a trace's (and a session's) messages from its root
 * observation, the one with no parent. The turn span used to get its trace
 * id from a made-up parent span ("0000000000000001"), so Langfuse found no
 * root and the Sessions view showed "This trace has no messages" for every
 * turn (owner report 2026-11-04; the "is_app_root" marker the SDK defines
 * was tried first and is ignored by Langfuse 4.72). OpenTelemetry asks the
 * id generator for a trace id only when a span has no parent, so the turn's
 * id is handed to it for exactly that one call; every other id is random.
 */
class TurnTraceIdGenerator implements IdGenerator {
  private readonly random = new RandomIdGenerator();
  private readonly pending = new AsyncLocalStorage<{ traceId: string | null }>();

  public withTraceId<T>(traceId: string, fn: () => T): T {
    return this.pending.run({ traceId }, fn);
  }

  /** Used once: the turn's root span takes it; any later parentless span gets a random id. */
  public generateTraceId(): string {
    const slot = this.pending.getStore();
    const traceId = slot?.traceId ?? null;
    if (slot) slot.traceId = null;
    return traceId ?? this.random.generateTraceId();
  }

  public generateSpanId(): string {
    return this.random.generateSpanId();
  }
}

/**
 * A parent span id that no span has. Langfuse's documented way to give a trace
 * our own id is a parent context carrying that trace id; the root then shows
 * as the trace's top observation.
 */

export interface LangfuseTelemetryOptions {
  environment: string;
  /** Called when exporting fails; the turn is never affected. */
  onError?: (error: unknown) => void;
  /** Test seam: an exporter in place of the network (e.g. InMemorySpanExporter). */
  exporter?: SpanExporter;
}

export function tracingEnvironmentFromEnv(env: NodeJS.ProcessEnv): string {
  return env.LANGFUSE_TRACING_ENVIRONMENT || (env.NODE_ENV === "production" ? "production" : "dev");
}

export function createLangfuseTelemetry(
  config: LangfuseConfig,
  options: LangfuseTelemetryOptions,
): TurnTelemetry {
  const onError = options.onError ?? (() => undefined);
  const processor = new LangfuseSpanProcessor({
    publicKey: config.publicKey,
    secretKey: config.secretKey,
    baseUrl: config.host,
    environment: options.environment,
    mask: ({ data }) => maskTraceData(data),
    ...(options.exporter ? { exporter: options.exporter } : {}),
  });
  const ids = new TurnTraceIdGenerator();
  const versions = turnVersions();
  const provider = new BasicTracerProvider({ spanProcessors: [processor], idGenerator: ids });
  // Without a context manager, child spans cannot find their parent across awaits.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  setLangfuseTracerProvider(provider);
  setToolCallObserver({ around: recordToolCall });

  return {
    inTurn<T>(start: TurnTraceStart, fn: (root: TurnRootSpan) => Promise<T>): Promise<T> {
      // From the root context, so a span some other library left active can never become its parent.
      return context.with(ROOT_CONTEXT, () =>
        propagateAttributes(
          {
            sessionId: start.sessionId,
            userId: start.customerId,
            traceName: TURN_TRACE_NAME,
            tags: turnTags(start),
            metadata: {
              channel: start.channel,
              agentName: config.identity.agentName,
              // What produced this turn (roadmap 11): prompt fingerprints, data version,
              // reply-check version (E05), release.
              composePromptVersion: versions.composePrompt,
              classifyPromptVersion: versions.classifyPrompt,
              dataVersion: versions.data,
              verifierSetVersion: versions.verifierSet,
              release: versions.release,
              // Which goal was in force, so an audit can tell what the answer was given against.
              goalId: start.goal?.goalId ?? "none",
              goalVersion: start.goal ? String(start.goal.version) : "none",
            },
          },
          () =>
            stepClock.run(() =>
              ids.withTraceId(toOtelTraceId(start.traceId), () =>
                startActiveObservation(TURN_TRACE_NAME, async (span) => {
                  span.update({ input: start.input });
                  // Langfuse's own release field, so traces filter by deployment.
                  span.otelSpan.setAttribute("langfuse.release", versions.release);
                  const root: TurnRootSpan = {
                    finish: (output, metadata) => {
                      try {
                        span.update({ output, metadata });
                      } catch (error) {
                        onError(error);
                      }
                    },
                  };
                  return fn(root);
                }),
              ),
            ),
        ),
      );
    },

    aroundStep(step: StepSpanInfo, run: () => Promise<unknown>): Promise<unknown> {
      const startMs = stepClock.nextStepStart();
      return startActiveObservation(
        stepSpanName(step.position, step.id),
        async (span) => {
          const input = stepInput(step.input);
          span.update({ input });
          try {
            const result = await run();
            addGenerations(llmCallsOf(result), onError);
            addEvaluations(verdictsOf(result), onError);
            span.update({ output: stepOutput(input, result) });
            if ((result as { kind?: unknown })?.kind === "halt") {
              span.update({ statusMessage: String((result as { reason?: unknown }).reason) });
            }
            return result;
          } catch (error) {
            span.update({
              level: "ERROR",
              statusMessage: error instanceof Error ? error.message : String(error),
            });
            throw error;
          } finally {
            // Ended here, never before its (possibly moved) start.
            span.end(new Date(Math.max(Date.now(), startMs)));
          }
        },
        { startTime: new Date(startMs), endOnExit: false },
      );
    },

    async flush() {
      try {
        await provider.forceFlush();
      } catch (error) {
        onError(error);
      }
    },
  };
}

/**
 * Every tool call as its own "tool" observation under the step that made it
 * (07 run-tool): the tool's input, its checked output with its evidence, or
 * the contract error. Recorded only inside a turn, so a call made outside one
 * (an approval run later by a reviewer) does not start a trace of its own.
 */
function recordToolCall<T>(
  call: { tool: string; source: string; input: unknown },
  run: () => Promise<T>,
): Promise<T> {
  if (!trace.getActiveSpan()) return run();
  const startMs = stepClock.notBeforeStep(Date.now());
  return startActiveObservation(
    `tool:${call.tool}`,
    async (span) => {
      span.update({ input: call.input, metadata: { tool: call.tool, source: call.source } });
      try {
        const output = await run();
        span.update({ output });
        return output;
      } catch (error) {
        span.update({
          level: "ERROR",
          statusMessage: error instanceof ToolContractError ? error.message : "tool call failed",
        });
        throw error;
      }
    },
    { asType: "tool", startTime: new Date(startMs) },
  );
}

/**
 * Every check of a model-written reply as an "evaluator" under the step that
 * ran it (09 verify-output): the reply judged, the verdict and why, marked as
 * a warning when it failed. A pass is recorded too: an audit asks why a reply
 * was served as much as why one was refused.
 */
function addEvaluations(
  checks: Array<{ verdict: VerifierVerdict; reply: string }>,
  onError: (error: unknown) => void,
): void {
  for (const { verdict, reply } of checks) {
    try {
      const at = new Date(stepClock.notBeforeStep(Date.now()));
      startObservation(
        `verify:${verdict.verifierId}`,
        {
          input: { reply },
          output: { passed: verdict.passed, category: verdict.category, reason: verdict.reason },
          metadata: { verifierId: verdict.verifierId, kind: verdict.kind },
          ...(verdict.passed ? {} : { level: "WARNING" as const, statusMessage: verdict.reason }),
        },
        { asType: "evaluator", startTime: at },
      ).end(at);
    } catch (error) {
      onError(error);
    }
  }
}

/**
 * Keeps a turn's steps in order in Langfuse. Langfuse stores times to the
 * millisecond only and orders sibling observations by start time, so steps
 * that start in the same millisecond showed in any order (01, 05, 06, 07,
 * 03...; owner report 2026-11-04, six steps measured at the same .046). Each
 * step therefore starts at least 1 ms after the one before it in the turn:
 * a start is moved later by at most a few milliseconds, never earlier, and
 * anything inside a step (tool call, model call, check) starts no earlier
 * than its step, so no child shows before its parent.
 */
class TurnStepClock {
  private readonly turn = new AsyncLocalStorage<{ lastStepStartMs: number; stepStartMs: number }>();

  public run<T>(fn: () => T): T {
    return this.turn.run({ lastStepStartMs: -Infinity, stepStartMs: -Infinity }, fn);
  }

  /** The next step's start: now, or 1 ms after the previous step's start if that is later. */
  public nextStepStart(): number {
    const now = Date.now();
    const slot = this.turn.getStore();
    if (!slot) return now;
    const start = Math.max(now, slot.lastStepStartMs + 1);
    slot.lastStepStartMs = start;
    slot.stepStartMs = start;
    return start;
  }

  /** A time inside the current step: never before the step's own (possibly moved) start. */
  public notBeforeStep(ms: number): number {
    return Math.max(ms, this.turn.getStore()?.stepStartMs ?? -Infinity);
  }
}

const stepClock = new TurnStepClock();

/**
 * "chat" plus "turn-01": two-digit numbers, so tags sort in turn order in
 * Langfuse's lists; "experiment:<id>" when the developer view records the
 * turn to an experiment, so its turns can be filtered there.
 */
export function turnTags(
  start: Pick<TurnTraceStart, "channel" | "turnNumber" | "experimentId">,
): string[] {
  return [
    start.channel,
    ...(start.turnNumber === undefined
      ? []
      : [`turn-${String(start.turnNumber).padStart(2, "0")}`]),
    ...(start.experimentId ? [`experiment:${start.experimentId}`] : []),
  ];
}

/**
 * One generation per live-model request, nested under the step that made it.
 * Calls are reported after they finish, so each is laid out ending now and
 * back to back, which matches how the steps run them (one after another).
 */
function addGenerations(calls: LlmCall[], onError: (error: unknown) => void): void {
  let endMs = stepClock.notBeforeStep(Date.now());
  for (const call of [...calls].reverse()) {
    try {
      const startMs = stepClock.notBeforeStep(endMs - call.durationMs);
      const generation = startObservation(
        `${call.purpose}:${call.model}`,
        {
          model: call.model,
          // What the model was sent and what it answered (masked on export), for audit.
          ...(call.exchange
            ? {
                input: call.exchange.prompt,
                output:
                  call.exchange.reply === null
                    ? null
                    : [{ role: "assistant", content: call.exchange.reply }],
              }
            : {}),
          ...(call.tokensIn === null && call.tokensOut === null
            ? {}
            : { usageDetails: { input: call.tokensIn ?? 0, output: call.tokensOut ?? 0 } }),
          metadata: {
            purpose: call.purpose,
            provider: call.provider,
            attempts: String(call.attempts),
            ...(call.confidence === null ? {} : { confidence: String(call.confidence) }),
          },
          ...(call.status === "error"
            ? { level: "ERROR" as const, statusMessage: call.error ?? "failed" }
            : {}),
        },
        { asType: "generation", startTime: new Date(startMs) },
      );
      generation.end(new Date(Math.max(endMs, startMs)));
      endMs = startMs;
    } catch (error) {
      onError(error);
    }
  }
}
