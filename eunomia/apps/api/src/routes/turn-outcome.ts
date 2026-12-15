import type { TurnRecordRef } from "../shared/turn-facts.js";
import { DEFAULT_TURN_DEADLINE_MS } from "./chat-turn.js";
import type { ConsentRecord } from "../agent/consent.js";
import type { FastifyInstance } from "fastify";
import type { LlmCall } from "../agent/llm-call.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import { TraceWriteWaitExceededError, type TraceService } from "../trace/service.js";
import {
  buildPolicyAuditRecord,
  recordPolicyAuditWithPolicy,
  type PolicySummary,
} from "./chat-support.js";

/**
 * The longest a turn waits for its trace to be written, queue wait included
 * (E11, doc 19 section 4, item 15). The turn deadline (DEFAULT_TURN_DEADLINE_MS,
 * 20 s) covers only the turn's pipeline; the trace write comes after it and
 * waits its place in the trace service's one-at-a-time queue. With a database
 * that hangs, each queued write can take the database's own limits (up to 6 s
 * each), and they add up, so before this limit turns got no reply at all.
 *
 * Why 3 s: the graceful stop (GRACEFUL_STOP_LIMIT_MS, 25 s, in
 * shared/graceful-stop.ts) and the web app's chat limit
 * (DEFAULT_UPSTREAM_TIMEOUT_MS, 25 s) both allow 5 s after the turn deadline.
 * 3 s of that is for the trace write, leaving 2 s for the policy audit
 * append and sending the reply, so even a turn that used its whole deadline
 * answers before either gives up. A healthy write takes a few milliseconds,
 * and a whole turn's p95 at 50 parallel connections, queue waits included,
 * was under 0.2 s (doc 19, section 2.3), so 3 s is only reached when the
 * database is in trouble.
 * It also matches the database pool's 3 s limit for getting a connection.
 * Checked against both limits by routes/turn-outcome.test.ts.
 */
export const TURN_TRACE_WAIT_LIMIT_MS = 3_000;

/**
 * The time after the turn's request arrived by which its trace must be
 * written: the turn deadline plus the trace wait, 23 s. Some reads happen
 * before the deadline starts (the customer's goal, the conversation), each
 * up to the database pool's 3 s, so a fixed 3 s wait after the pipeline
 * alone could still end past 25 s (the fault run of doc 19, item 15, saw
 * that). The wait is therefore the smaller of TURN_TRACE_WAIT_LIMIT_MS and
 * the time left until this point, and none once it has passed.
 */
export const TURN_TRACE_WRITTEN_BY_MS = DEFAULT_TURN_DEADLINE_MS + TURN_TRACE_WAIT_LIMIT_MS;

/** How long this turn may still wait for its trace write (see TURN_TRACE_WRITTEN_BY_MS). */
export function traceWaitLimitMs(turnStartedAt: number, now: number = Date.now()): number {
  const leftMs = turnStartedAt + TURN_TRACE_WRITTEN_BY_MS - now;
  return Math.max(0, Math.min(TURN_TRACE_WAIT_LIMIT_MS, leftMs));
}

/**
 * Retry-After, in seconds, on the "audit persistence unavailable" 503. The
 * same 5 s the public API gives while the server lock is lost: the server
 * lock checks the database every 5 s, so a client retrying sooner would most
 * likely meet the same trouble.
 */
export const AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

export interface TurnIdentity {
  traceId: string;
  customerId: string;
  startedAt: number;
}

export interface PersistTurnOutcomeInput {
  app: FastifyInstance;
  traceService: TraceService;
  policyAuditService: PolicyAuditService;
  strictAuditOutcomes: Set<PolicyAuditRecord["outcome"]>;
  turn: TurnIdentity;
  outcome: PolicyAuditRecord["outcome"];
  intent: string;
  model: string | null;
  toolName: string | null;
  policy: PolicySummary;
  degradationReason?: string | null;
  classifierPrimaryAttempted?: boolean | null;
  classifierPrimaryAttempts?: number | null;
  classifierFallbackUsed?: boolean | null;
  errorClass?: string | null;
  llmCalls?: LlmCall[];
  replyChecks?: Array<{ verifierId: string; passed: boolean }>;
  consent?: ConsentRecord | null;
  goal?: TurnRecordRef | null;
  latencyMs?: number;
  writeTrace?: boolean;
}

export async function persistTurnOutcomeWithPolicy(
  input: PersistTurnOutcomeInput,
): Promise<boolean> {
  const latencyMs = input.latencyMs ?? Date.now() - input.turn.startedAt;

  if (input.writeTrace !== false) {
    const written = await recordTraceWithinLimit(input, latencyMs);
    // Fail closed: a turn whose trace is not written is not served (503).
    if (!written) return false;
  }

  return recordPolicyAuditWithPolicy(
    input.app,
    input.policyAuditService,
    buildPolicyAuditRecord({
      traceId: input.turn.traceId,
      customerId: input.turn.customerId,
      intent: input.intent,
      model: input.model,
      riskTier: input.policy.riskTier,
      actionClass: input.policy.actionClass,
      requiresReviewerApproval: input.policy.requiresReviewerApproval,
      decision: input.policy.decision,
      degradationReason: input.degradationReason ?? null,
      classifierPrimaryAttempted: input.classifierPrimaryAttempted ?? null,
      classifierPrimaryAttempts: input.classifierPrimaryAttempts ?? null,
      classifierFallbackUsed: input.classifierFallbackUsed ?? null,
      outcome: input.outcome,
      timestamp: new Date().toISOString(),
    }),
    input.strictAuditOutcomes,
  );
}

/**
 * Writes the turn's trace, waiting at most traceWaitLimitMs(). False
 * when the limit was hit: the caller answers "audit persistence unavailable"
 * and the policy audit record is not attempted, as for any turn not served.
 * Any other failure of the write is thrown as before (doc 19, item 4).
 */
async function recordTraceWithinLimit(
  input: PersistTurnOutcomeInput,
  latencyMs: number,
): Promise<boolean> {
  try {
    await input.traceService.record(
      {
        traceId: input.turn.traceId,
        customerId: input.turn.customerId,
        intent: input.intent,
        outcome: input.outcome,
        latencyMs,
        model: input.model,
        toolName: input.toolName,
        policyDecision: input.policy.decision,
        degradationReason: input.degradationReason ?? null,
        classifierPrimaryAttempted: input.classifierPrimaryAttempted ?? null,
        classifierPrimaryAttempts: input.classifierPrimaryAttempts ?? null,
        classifierFallbackUsed: input.classifierFallbackUsed ?? null,
        errorClass: input.errorClass ?? null,
        llmCalls: input.llmCalls,
        replyChecks: input.replyChecks,
        consent: input.consent ?? null,
        goal: input.goal ?? null,
      },
      { waitLimitMs: traceWaitLimitMs(input.turn.startedAt) },
    );
    return true;
  } catch (error) {
    if (!(error instanceof TraceWriteWaitExceededError)) throw error;
    input.app.log.error(
      {
        traceId: error.traceId,
        customerId: input.turn.customerId,
        waitLimitMs: error.waitLimitMs,
        // Started: the write may still finish and keep a trace for this unserved turn.
        writeStarted: error.started,
        alert: true,
      },
      "trace write waited too long; turn not served",
    );
    return false;
  }
}
