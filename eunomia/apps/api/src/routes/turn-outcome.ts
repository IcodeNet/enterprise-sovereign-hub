import type { TurnRecordRef } from "../shared/turn-facts.js";
import type { ConsentRecord } from "../agent/consent.js";
import type { FastifyInstance } from "fastify";
import type { LlmCall } from "../agent/llm-call.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import type { TraceService } from "../trace/service.js";
import {
  buildPolicyAuditRecord,
  recordPolicyAuditWithPolicy,
  type PolicySummary,
} from "./chat-support.js";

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
    await input.traceService.record({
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
    });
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
