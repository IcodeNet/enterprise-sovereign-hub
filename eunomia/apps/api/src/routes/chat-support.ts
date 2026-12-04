import type { FastifyInstance } from "fastify";
import type { ToolResult } from "../agent/eunomia-agent.js";
import { questionPill } from "../agent/customer-questions.js";
import type { ToolHint } from "../agent/eunomia-agent.js";
import { domainFloor, installationFloor, type DomainPack } from "../domain/domain-pack.js";
import type { IntentPolicyDecision } from "../agent/action-policy.js";
import {
  CHALLENGE_REASON_OPTIONS,
  CHALLENGE_REQUESTED_ACTION_OPTIONS,
} from "../challenge/contracts.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import {
  POLICY_AUDIT_OUTCOME_METADATA,
  type PolicyAuditOutcome,
  type PolicyAuditRecord,
} from "../policy-audit/contracts.js";
import { cliErrorMessage } from "../policy-audit/cli-error-message.js";

export function buildExplanation(
  toolResult: ToolResult | null,
  toolCalled: string | null,
  traceId: string,
): {
  summary: string;
  evidence: string[];
  source: { tool: string; generatedAt: string; traceId: string };
  /** The tool's own evidence: data source, when it was read, data version, coverage notes. */
  data?: { source: string; asOf: string; version: string; notes: string[] };
  policy: { id: string; version: string };
} {
  const source = {
    tool: toolCalled ?? "none",
    generatedAt: new Date().toISOString(),
    traceId,
  };
  const policy = { id: "explainability-tool-summary", version: "v1" };

  return !toolResult || toolResult.rows.length === 0
    ? {
        summary: "No tool output was used for this reply.",
        evidence: [],
        source,
        policy,
      }
    : {
        summary: `This reply used ${toolResult.title.toLowerCase()} data.`,
        evidence: toolResult.rows.slice(0, 3).map((row) => `${row.label}: ${row.value}`),
        source,
        ...(toolResult.evidence
          ? {
              data: {
                source: toolResult.evidence.source,
                asOf: toolResult.evidence.asOf,
                version: toolResult.evidence.version,
                notes: toolResult.evidence.notes,
              },
            }
          : {}),
        policy,
      };
}

export function buildChallenge(traceId: string) {
  return {
    path: "/v1/challenges",
    method: "POST",
    traceId,
    reasonOptions: [...CHALLENGE_REASON_OPTIONS],
    requestedActionOptions: [...CHALLENGE_REQUESTED_ACTION_OPTIONS],
  };
}

async function recordPolicyAuditBestEffort(
  app: FastifyInstance,
  policyAuditService: PolicyAuditService,
  record: PolicyAuditRecord,
): Promise<boolean> {
  try {
    await policyAuditService.record(record);
    return true;
  } catch (error) {
    app.log.error(
      {
        traceId: record.traceId,
        customerId: record.customerId,
        intent: record.intent,
        outcome: record.outcome,
        error: cliErrorMessage(error),
      },
      "policy audit persistence failed",
    );
    return false;
  }
}

export async function recordPolicyAuditWithPolicy(
  app: FastifyInstance,
  policyAuditService: PolicyAuditService,
  record: PolicyAuditRecord,
  strictAuditOutcomes: Set<PolicyAuditRecord["outcome"]>,
): Promise<boolean> {
  const persisted = await recordPolicyAuditBestEffort(app, policyAuditService, record);
  return persisted || !strictAuditOutcomes.has(record.outcome);
}

export function deriveIncidentMetadata(
  outcome: PolicyAuditOutcome,
): Pick<PolicyAuditRecord, "incidentTaxonomy" | "controlCategory"> {
  const metadata = POLICY_AUDIT_OUTCOME_METADATA[outcome];
  return {
    incidentTaxonomy: metadata.incidentTaxonomy,
    controlCategory: metadata.controlCategory,
  };
}

export function buildPolicyAuditRecord(
  record: Omit<PolicyAuditRecord, "incidentTaxonomy" | "controlCategory">,
): PolicyAuditRecord {
  return {
    ...record,
    ...deriveIncidentMetadata(record.outcome),
  };
}

/**
 * The questions offered after a turn the guardrails or policy refused, a
 * handoff, or a checkpoint: the domain's own (pack.json, floor; fix 2), so a
 * council offers council questions. Savings keeps the same pills it had.
 * There is no "ask a reviewer" pill while an action waits: the reviewer has
 * already been asked, and that pill's text read as a new request. Each pill
 * is one meaning; a combined "balances and coverage" question matched two
 * intents in the classifier.
 */
export const safeHints = (pack?: DomainPack): ToolHint[] =>
  floorOf(pack).safeHints.map((hint) => questionPill(hint.id, hint.question));

/**
 * The warm decline for a personal recommendation (safety floor, advice
 * boundary in docs/best-practices/02): says why, points to a professional,
 * and offers the neutral facts the assistant can give. No figures and no
 * links. The words are the domain's own (pack.json, floor; fix 2): a savings
 * platform points to a regulated financial adviser, a council to its staff.
 */
export const adviceDeclineReply = (env: NodeJS.ProcessEnv = process.env): string =>
  installationFloor(env).adviceDecline;

/** After the advice decline: the facts it said it can still give, neutral questions only, nothing that ranks. */
export const adviceHints = (pack?: DomainPack): ToolHint[] =>
  floorOf(pack).adviceHints.map((hint) => questionPill(hint.id, hint.question));

/** The given pack's floor, or the installation's when the caller has none. */
const floorOf = (pack?: DomainPack) => (pack ? domainFloor(pack) : installationFloor());

export interface PolicySummary {
  riskTier: PolicyAuditRecord["riskTier"];
  actionClass: PolicyAuditRecord["actionClass"];
  requiresReviewerApproval: boolean;
  decision: "allow" | "deny";
}

export function summarisePolicyDecision(decision: IntentPolicyDecision): PolicySummary {
  return {
    riskTier: decision.riskTier,
    actionClass: decision.actionClass,
    requiresReviewerApproval: decision.requiresReviewerApproval,
    decision: decision.allowed ? "allow" : "deny",
  };
}
