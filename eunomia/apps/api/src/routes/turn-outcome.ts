import type { TurnRecordRef } from "../shared/turn-facts.js";
import { TURN_TRACE_WAIT_LIMIT_MS, TURN_TRACE_WRITTEN_BY_MS } from "./chat-turn.js";

// Defined beside the turn deadline (graceful stop reads them there); re-exported for callers.
export { TURN_TRACE_WAIT_LIMIT_MS, TURN_TRACE_WRITTEN_BY_MS };
import type { ConsentRecord } from "../agent/consent.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { LlmCall } from "../agent/llm-call.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import { isDatabaseUnavailableError } from "../shared/database-unavailable.js";
import { TraceWriteWaitExceededError, type TraceService } from "../trace/service.js";
import {
  buildPolicyAuditRecord,
  recordPolicyAuditWithPolicy,
  type PolicySummary,
} from "./chat-support.js";

/**
 * How long this turn may still wait for its trace write: the smaller of
 * TURN_TRACE_WAIT_LIMIT_MS and the time left until TURN_TRACE_WRITTEN_BY_MS
 * after the request arrived, and none once that has passed.
 */
export function traceWaitLimitMs(arrivedAt: number, now: number = Date.now()): number {
  const leftMs = arrivedAt + TURN_TRACE_WRITTEN_BY_MS - now;
  return Math.max(0, Math.min(TURN_TRACE_WAIT_LIMIT_MS, leftMs));
}

/**
 * Retry-After, in seconds, on the "audit persistence unavailable" 503. The
 * same 5 s the public API gives while the server lock is lost: the server
 * lock checks the database every 5 s, so a client retrying sooner would most
 * likely meet the same trouble.
 */
export const AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

/**
 * When the request arrived: Fastify starts `reply.elapsedTime` when it
 * receives the request, before any hook (sign-in, idempotency, the platform
 * key) or read, so this covers time a route's own start time would miss.
 */
export function requestArrivedAt(reply: FastifyReply, now: number = Date.now()): number {
  return now - reply.elapsedTime;
}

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
  /**
   * When the request arrived, by Fastify's clock (`requestArrivedAt(reply)`):
   * the trace wait ends TURN_TRACE_WRITTEN_BY_MS after it.
   */
  requestArrivedAt: number;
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
 * when the limit was hit, or when the database could not be reached
 * (isDatabaseUnavailableError: stopped, restarting, connection lost or too
 * slow; doc 19, item 4): the caller answers "audit persistence unavailable"
 * with Retry-After, and the policy audit record is not attempted, as for any
 * turn not served. Any other failure of the write (a constraint violation, a
 * bug) is thrown as before and stays the generic 500: a retry would not help.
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
      { waitLimitMs: traceWaitLimitMs(input.requestArrivedAt) },
    );
    return true;
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      input.app.log.error(
        { traceId: input.turn.traceId, customerId: input.turn.customerId, err: error, alert: true },
        "trace write could not reach the database; turn not served",
      );
      return false;
    }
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
