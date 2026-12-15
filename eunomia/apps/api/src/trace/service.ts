import type { TurnRecordRef } from "../shared/turn-facts.js";
import type { ConsentRecord } from "../agent/consent.js";
import {
  JsonTraceRepository,
  type TraceRecord,
  type TraceRepository,
  type TraceStore,
} from "./store.js";
import type { TraceSink } from "./langfuse-sink.js";
import type { LlmCall } from "../agent/llm-call.js";
import type { AuthenticatedUser } from "../auth/auth.js";
import { SerialQueue } from "../shared/serial-queue.js";
import { canSeeRecord } from "../auth/permissions.js";

const DEFAULT_TRACE_LATENCY_MS = 0;
const DEFAULT_TRACE_OUTCOME = "reply_served";

export interface TraceRecordInput {
  traceId: string;
  customerId: string;
  intent: string;
  outcome?: string;
  latencyMs?: number;
  tokensIn?: number | null;
  tokensOut?: number | null;
  model?: string | null;
  toolName?: string | null;
  policyDecision?: "allow" | "deny" | null;
  degradationReason?: string | null;
  classifierPrimaryAttempted?: boolean | null;
  classifierPrimaryAttempts?: number | null;
  classifierFallbackUsed?: boolean | null;
  errorClass?: string | null;
  llmCalls?: LlmCall[];
  replyChecks?: Array<{ verifierId: string; passed: boolean }>;
  consent?: ConsentRecord | null;
  goal?: TurnRecordRef | null;
}

/**
 * A trace write that did not finish within the caller's wait limit.
 * `started` says whether the write had already begun (it may still finish
 * and keep its trace) or was cancelled before it began (no trace is kept).
 */
export class TraceWriteWaitExceededError extends Error {
  public constructor(
    public readonly traceId: string,
    public readonly waitLimitMs: number,
    public readonly started: boolean,
  ) {
    super(`trace write for ${traceId} not finished within ${waitLimitMs} ms`);
    this.name = "TraceWriteWaitExceededError";
  }
}

export class TraceService {
  private readonly queue = new SerialQueue();

  private readonly store: TraceRepository;

  /** A record file (wrapped) or any TraceRepository, e.g. Postgres. */
  public constructor(
    store: TraceStore | TraceRepository,
    private readonly sink?: TraceSink,
  ) {
    this.store = "insertOnce" in store ? store : new JsonTraceRepository(store);
  }

  /**
   * Writes one trace, one write at a time in submission order.
   *
   * With `waitLimitMs`, the caller waits at most that long (queue wait and
   * write together) and then gets a TraceWriteWaitExceededError. What happens
   * to the write it gave up on (E11, doc 19 section 4, item 15):
   * A limit of zero or less fails at once without queueing the write.
   * - **Not started yet**: it is cancelled. When its place in the queue comes
   *   it does nothing and the next write runs. A turn that was answered 503
   *   then leaves no trace saying it was served, and the queue's order is
   *   untouched, because the skipped job still takes its place and ends.
   * - **Already started**: it is left to finish and its result is ignored.
   *   Stopping a database statement half-way is not possible from here
   *   without risking a half-written record, and the database's own time
   *   limits (3 s for a connection, 5 s per statement, 6 s for the client,
   *   `POSTGRES_TIME_LIMITS` in server.ts) bound how long it can run. The
   *   write is idempotent (`insertOnce` by trace id), so finishing late
   *   cannot duplicate or reorder anything; the error's `started` flag lets
   *   the caller log that such a trace may still appear.
   */
  public async record(
    input: TraceRecordInput,
    options: { waitLimitMs?: number } = {},
  ): Promise<TraceRecord> {
    const { waitLimitMs } = options;
    if (waitLimitMs === undefined) return this.queue.run(() => this.write(input));
    // No time left at all: never queue it, so a trace saying "served" cannot be
    // saved later for a turn whose caller has already answered 503.
    if (waitLimitMs <= 0) throw new TraceWriteWaitExceededError(input.traceId, waitLimitMs, false);

    let gaveUp = false;
    let started = false;
    const job = this.queue.run(async () => {
      if (gaveUp) throw new TraceWriteWaitExceededError(input.traceId, waitLimitMs, false);
      started = true;
      return this.write(input);
    });
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        gaveUp = true;
        reject(new TraceWriteWaitExceededError(input.traceId, waitLimitMs, started));
      }, waitLimitMs);
    });
    try {
      return await Promise.race([job, limit]);
    } finally {
      clearTimeout(timer);
      // Once given up on, the job's own outcome has no listener: keep it from
      // surfacing as an unhandled rejection.
      if (gaveUp) job.catch(() => undefined);
    }
  }

  /**
   * No "already written?" read first: `insertOnce` keeps the trace only if
   * its id is new and otherwise returns the one kept, so the read was a
   * second round trip to the database for the same answer (E11, doc 21
   * section 4, item 2). A repeat is still never published to the sink.
   */
  private async write(input: TraceRecordInput): Promise<TraceRecord> {
    const record: TraceRecord = {
      traceId: input.traceId,
      turnId: input.traceId,
      customerId: input.customerId,
      intent: input.intent,
      outcome: input.outcome ?? DEFAULT_TRACE_OUTCOME,
      latencyMs: input.latencyMs ?? DEFAULT_TRACE_LATENCY_MS,
      model: input.model ?? null,
      toolName: input.toolName ?? null,
      policyDecision: input.policyDecision ?? null,
      degradationReason: input.degradationReason ?? null,
      classifierPrimaryAttempted: input.classifierPrimaryAttempted ?? null,
      classifierPrimaryAttempts: input.classifierPrimaryAttempts ?? null,
      classifierFallbackUsed: input.classifierFallbackUsed ?? null,
      errorClass: input.errorClass ?? null,
      tokensIn: sumTokens(input.llmCalls, "tokensIn") ?? input.tokensIn ?? null,
      tokensOut: sumTokens(input.llmCalls, "tokensOut") ?? input.tokensOut ?? null,
      ...(input.replyChecks && input.replyChecks.length > 0
        ? { replyChecks: input.replyChecks }
        : {}),
      // Metadata only in the local file: prompts and replies go to Langfuse, masked, never here.
      ...(input.llmCalls && input.llmCalls.length > 0
        ? {
            llmCalls: input.llmCalls.map(({ exchange: _exchange, ...call }) => call),
          }
        : {}),
      ...(input.consent ? { consent: input.consent } : {}),
      ...(input.goal ? { goal: input.goal } : {}),
      createdAt: new Date().toISOString(),
    };

    const kept = await this.store.insertOnce(record);
    if (kept.inserted) this.sink?.publish(kept.record);
    return kept.record;
  }

  /**
   * Median time to a reply per live model, from this installation's own
   * turns (the model picker's "measured latency"): only models with at least
   * `minTurns` traced turns, so one slow first call is not shown as typical.
   */
  public async latencyByModel(
    minTurns = 3,
  ): Promise<Map<string, { medianMs: number; turns: number }>> {
    const byModel = new Map<string, number[]>();
    for (const { model, latencyMs } of await this.store.modelLatencies()) {
      byModel.set(model, [...(byModel.get(model) ?? []), latencyMs]);
    }
    const result = new Map<string, { medianMs: number; turns: number }>();
    for (const [model, times] of byModel) {
      if (times.length < minTurns) continue;
      const sorted = [...times].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
      result.set(model, { medianMs: Math.round(median), turns: times.length });
    }
    return result;
  }

  public async belongsToCustomer(traceId: string, customerId: string): Promise<boolean> {
    return (await this.store.get(traceId))?.customerId === customerId;
  }

  public async getForUser(traceId: string, user: AuthenticatedUser): Promise<TraceRecord | null> {
    const record = await this.store.get(traceId);
    return record && canSeeRecord(user, record.customerId) ? record : null;
  }
}

function sumTokens(calls: LlmCall[] | undefined, key: "tokensIn" | "tokensOut"): number | null {
  const values = (calls ?? []).map((call) => call[key]).filter((v): v is number => v !== null);
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0);
}
