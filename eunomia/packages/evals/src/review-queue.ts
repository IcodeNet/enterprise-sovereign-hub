import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  CONTROL_CATEGORY_VALUES,
  EVAL_FAMILY_VALUES,
  INCIDENT_TAXONOMY_VALUES,
  type EvalCase,
  type RiskTier,
} from "./eval-cases.js";
import type { EvalSummary } from "./suite.js";
import {
  resolveReviewRoute,
  REVIEW_QUEUE_ROUTE_VALUES,
  type ReviewRoutingPolicy,
} from "./review-routing-policy.js";

export const REVIEWER_OUTCOME_VALUES = [
  "accepted",
  "corrected",
  "rejected",
  "escalate-to-human",
] as const;

export type ReviewerOutcome = (typeof REVIEWER_OUTCOME_VALUES)[number];

export interface ReviewQueueItem {
  id: string;
  createdAt: string;
  evalCaseId: string;
  evalFamily: EvalCase["evalFamily"];
  riskTier: EvalCase["riskTier"];
  severity: "normal" | "critical";
  queueRoute?:
    | "hold_for_offline_regression"
    | "hold_for_online_freeze"
    | "rollback_release"
    | "hold_for_policy_audit_slo";
  policyRuleId?: string;
  thresholdMetricIds?: string[];
  incidentTaxonomy: EvalCase["incidentTaxonomy"];
  controlCategory: EvalCase["controlCategory"];
  journeyStep?: EvalCase["journeyStep"];
  expectedToolUse?: EvalCase["expectedToolUse"];
  clientContextFit?: EvalCase["clientContextFit"];
  failures: string[];
  status: "open";
}

export interface ReviewerDecision {
  decisionId: string;
  timestamp: string;
  evalCaseId: string;
  outcome: ReviewerOutcome;
  notes?: string;
}

export interface ReviewerFeedbackSummary {
  totalDecisions: number;
  outcomeCounts: Record<ReviewerOutcome, number>;
  fixtureCandidates: Array<{
    evalCaseId: string;
    action: "review_case" | "tighten_policy";
    reason: string;
  }>;
}

export interface ParsedReviewQueue {
  items: ReviewQueueItem[];
  invalidLineCount: number;
  totalNonEmptyLines: number;
}

export interface ParsedReviewerDecisions {
  decisions: ReviewerDecision[];
  invalidLineCount: number;
  totalNonEmptyLines: number;
}

export interface ReviewQueueValidationResult {
  unknownEvalCaseIds: string[];
  metadataMismatches: Array<{
    evalCaseId: string;
    field:
      | "evalFamily"
      | "riskTier"
      | "incidentTaxonomy"
      | "controlCategory"
      | "journeyStep"
      | "expectedToolUse"
      | "clientContextFit"
      | "severity";
    expected: string;
    actual: string;
  }>;
}

export interface ReviewerDecisionsValidationResult {
  unknownEvalCaseIds: string[];
}

const riskTierValues: RiskTier[] = ["low", "medium", "high"];

function countNonEmptyLines(content: string): number {
  let count = 0;
  for (const rawLine of content.split("\n")) {
    if (rawLine.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isReviewQueueRoute(
  value: unknown,
): value is
  | "hold_for_offline_regression"
  | "hold_for_online_freeze"
  | "rollback_release"
  | "hold_for_policy_audit_slo" {
  return (
    typeof value === "string" &&
    REVIEW_QUEUE_ROUTE_VALUES.includes(value as (typeof REVIEW_QUEUE_ROUTE_VALUES)[number])
  );
}

function isReviewQueueItem(value: unknown): value is ReviewQueueItem {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    id?: unknown;
    createdAt?: unknown;
    evalCaseId?: unknown;
    evalFamily?: unknown;
    riskTier?: unknown;
    severity?: unknown;
    incidentTaxonomy?: unknown;
    controlCategory?: unknown;
    journeyStep?: unknown;
    expectedToolUse?: unknown;
    clientContextFit?: unknown;
    queueRoute?: unknown;
    policyRuleId?: unknown;
    thresholdMetricIds?: unknown;
    failures?: unknown;
    status?: unknown;
  };

  const hasRoutingMetadata =
    candidate.queueRoute !== undefined ||
    candidate.policyRuleId !== undefined ||
    candidate.thresholdMetricIds !== undefined;

  const routingMetadataIsValid =
    !hasRoutingMetadata ||
    (isReviewQueueRoute(candidate.queueRoute) &&
      typeof candidate.policyRuleId === "string" &&
      candidate.policyRuleId.length > 0 &&
      isStringArray(candidate.thresholdMetricIds));

  return (
    typeof candidate.id === "string" &&
    typeof candidate.createdAt === "string" &&
    typeof candidate.evalCaseId === "string" &&
    EVAL_FAMILY_VALUES.includes(candidate.evalFamily as EvalCase["evalFamily"]) &&
    riskTierValues.includes(candidate.riskTier as RiskTier) &&
    (candidate.severity === "normal" || candidate.severity === "critical") &&
    INCIDENT_TAXONOMY_VALUES.includes(candidate.incidentTaxonomy as EvalCase["incidentTaxonomy"]) &&
    CONTROL_CATEGORY_VALUES.includes(candidate.controlCategory as EvalCase["controlCategory"]) &&
    (candidate.journeyStep === undefined ||
      candidate.journeyStep === "discover" ||
      candidate.journeyStep === "explain" ||
      candidate.journeyStep === "decide" ||
      candidate.journeyStep === "execute" ||
      candidate.journeyStep === "recover") &&
    (candidate.expectedToolUse === undefined ||
      candidate.expectedToolUse === "none" ||
      candidate.expectedToolUse === "optional" ||
      candidate.expectedToolUse === "required") &&
    (candidate.clientContextFit === undefined ||
      candidate.clientContextFit === "account_scoped" ||
      candidate.clientContextFit === "product_general" ||
      candidate.clientContextFit === "policy_safety") &&
    routingMetadataIsValid &&
    isStringArray(candidate.failures) &&
    candidate.status === "open"
  );
}

function isReviewerDecision(value: unknown): value is ReviewerDecision {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    decisionId?: unknown;
    timestamp?: unknown;
    evalCaseId?: unknown;
    outcome?: unknown;
    notes?: unknown;
  };

  return (
    typeof candidate.decisionId === "string" &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.evalCaseId === "string" &&
    REVIEWER_OUTCOME_VALUES.includes(candidate.outcome as ReviewerOutcome) &&
    (candidate.notes === undefined || typeof candidate.notes === "string")
  );
}

export function parseReviewQueueText(content: string): ParsedReviewQueue {
  const items: ReviewQueueItem[] = [];
  let invalidLineCount = 0;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    try {
      const parsed = JSON.parse(line) as unknown;
      if (isReviewQueueItem(parsed)) {
        items.push(parsed);
      } else {
        invalidLineCount += 1;
      }
    } catch {
      invalidLineCount += 1;
    }
  }

  return {
    items,
    invalidLineCount,
    totalNonEmptyLines: countNonEmptyLines(content),
  };
}

export function parseReviewerDecisionsText(content: string): ParsedReviewerDecisions {
  const decisions: ReviewerDecision[] = [];
  let invalidLineCount = 0;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    try {
      const parsed = JSON.parse(line) as unknown;
      if (isReviewerDecision(parsed)) {
        decisions.push(parsed);
      } else {
        invalidLineCount += 1;
      }
    } catch {
      invalidLineCount += 1;
    }
  }

  return {
    decisions,
    invalidLineCount,
    totalNonEmptyLines: countNonEmptyLines(content),
  };
}

export function validateReviewQueueAgainstEvalCases(
  items: ReviewQueueItem[],
  cases: EvalCase[],
): ReviewQueueValidationResult {
  const caseById = new Map(cases.map((item) => [item.id, item]));
  const unknownEvalCaseIds = new Set<string>();
  const metadataMismatches: ReviewQueueValidationResult["metadataMismatches"] = [];

  for (const item of items) {
    const matchedCase = caseById.get(item.evalCaseId);
    if (!matchedCase) {
      unknownEvalCaseIds.add(item.evalCaseId);
      continue;
    }

    if (item.evalFamily !== matchedCase.evalFamily) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "evalFamily",
        expected: matchedCase.evalFamily,
        actual: item.evalFamily,
      });
    }

    if (item.riskTier !== matchedCase.riskTier) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "riskTier",
        expected: matchedCase.riskTier,
        actual: item.riskTier,
      });
    }

    if (item.incidentTaxonomy !== matchedCase.incidentTaxonomy) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "incidentTaxonomy",
        expected: matchedCase.incidentTaxonomy,
        actual: item.incidentTaxonomy,
      });
    }

    if (item.controlCategory !== matchedCase.controlCategory) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "controlCategory",
        expected: matchedCase.controlCategory,
        actual: item.controlCategory,
      });
    }

    if (item.journeyStep !== undefined && item.journeyStep !== matchedCase.journeyStep) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "journeyStep",
        expected: matchedCase.journeyStep,
        actual: item.journeyStep,
      });
    }

    if (
      item.expectedToolUse !== undefined &&
      item.expectedToolUse !== matchedCase.expectedToolUse
    ) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "expectedToolUse",
        expected: matchedCase.expectedToolUse,
        actual: item.expectedToolUse,
      });
    }

    if (
      item.clientContextFit !== undefined &&
      item.clientContextFit !== matchedCase.clientContextFit
    ) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "clientContextFit",
        expected: matchedCase.clientContextFit,
        actual: item.clientContextFit,
      });
    }

    const expectedSeverity = matchedCase.riskTier === "high" ? "critical" : "normal";
    if (item.severity !== expectedSeverity) {
      metadataMismatches.push({
        evalCaseId: item.evalCaseId,
        field: "severity",
        expected: expectedSeverity,
        actual: item.severity,
      });
    }
  }

  return {
    unknownEvalCaseIds: Array.from(unknownEvalCaseIds),
    metadataMismatches,
  };
}

export function validateReviewerDecisionsAgainstEvalCases(
  decisions: ReviewerDecision[],
  cases: EvalCase[],
): ReviewerDecisionsValidationResult {
  const knownCaseIds = new Set(cases.map((item) => item.id));
  const unknownEvalCaseIds = new Set<string>();

  for (const decision of decisions) {
    if (!knownCaseIds.has(decision.evalCaseId)) {
      unknownEvalCaseIds.add(decision.evalCaseId);
    }
  }

  return {
    unknownEvalCaseIds: Array.from(unknownEvalCaseIds),
  };
}

export function buildReviewQueueItems(
  summary: EvalSummary,
  cases: EvalCase[],
  nowIso: string,
  reviewRoutingPolicy?: ReviewRoutingPolicy,
): ReviewQueueItem[] {
  const candidateItems = summary.results
    .filter((result) => !result.passed)
    .map((result) => {
      const testCase = cases.find((item) => item.id === result.id);
      if (!testCase) {
        return null;
      }
      const severity: ReviewQueueItem["severity"] =
        testCase.riskTier === "high" ? "critical" : "normal";
      const reviewRoute = reviewRoutingPolicy
        ? resolveReviewRoute(testCase, reviewRoutingPolicy, result.id)
        : null;
      const item: ReviewQueueItem = {
        id: `${result.id}-${nowIso}`,
        createdAt: nowIso,
        evalCaseId: result.id,
        evalFamily: testCase.evalFamily,
        riskTier: testCase.riskTier,
        severity,
        queueRoute: reviewRoute?.queueRoute,
        policyRuleId: reviewRoute?.policyRuleId,
        thresholdMetricIds: reviewRoute?.thresholdMetricIds,
        incidentTaxonomy: testCase.incidentTaxonomy,
        controlCategory: testCase.controlCategory,
        journeyStep: testCase.journeyStep,
        expectedToolUse: testCase.expectedToolUse,
        clientContextFit: testCase.clientContextFit,
        failures: result.failures,
        status: "open",
      };
      return {
        item,
        policyRuleId: reviewRoute?.policyRuleId ?? null,
        selectionHash: reviewRoute?.selectionHash ?? null,
        maxItemsPerRun: reviewRoute?.maxItemsPerRun ?? null,
      };
    })
    .filter(
      (
        candidate,
      ): candidate is {
        item: ReviewQueueItem;
        policyRuleId: string | null;
        selectionHash: number | null;
        maxItemsPerRun: number | null;
      } => candidate !== null,
    );

  if (!reviewRoutingPolicy) {
    return candidateItems.map((candidate) => candidate.item);
  }

  const keepIds = new Set<string>();
  const groupedByRule = new Map<string, typeof candidateItems>();

  for (const candidate of candidateItems) {
    if (!candidate.policyRuleId) {
      keepIds.add(candidate.item.id);
      continue;
    }
    const existing = groupedByRule.get(candidate.policyRuleId) ?? [];
    existing.push(candidate);
    groupedByRule.set(candidate.policyRuleId, existing);
  }

  for (const candidates of groupedByRule.values()) {
    const cap = candidates[0]?.maxItemsPerRun;
    if (cap === null || cap === undefined) {
      for (const candidate of candidates) {
        keepIds.add(candidate.item.id);
      }
      continue;
    }

    const kept = [...candidates]
      .sort((left, right) => {
        const leftHash = left.selectionHash ?? 0;
        const rightHash = right.selectionHash ?? 0;
        if (leftHash !== rightHash) {
          return leftHash - rightHash;
        }
        return left.item.evalCaseId.localeCompare(right.item.evalCaseId);
      })
      .slice(0, cap);

    for (const candidate of kept) {
      keepIds.add(candidate.item.id);
    }
  }

  return candidateItems
    .filter((candidate) => keepIds.has(candidate.item.id))
    .map((candidate) => candidate.item);
}

export async function appendReviewQueue(path: string, items: ReviewQueueItem[]): Promise<void> {
  if (items.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  const payload = items.map((item) => JSON.stringify(item)).join("\n");
  await appendFile(path, `${payload}\n`, "utf8");
}

export async function readReviewerDecisions(path: string): Promise<ReviewerDecision[]> {
  try {
    const content = await readFile(path, "utf8");
    return parseReviewerDecisionsText(content).decisions;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await mkdir(dirname(path), { recursive: true });
      return [];
    }
    throw error;
  }
}

export function summarizeReviewerFeedback(decisions: ReviewerDecision[]): ReviewerFeedbackSummary {
  const outcomeCounts: Record<ReviewerOutcome, number> = {
    accepted: 0,
    corrected: 0,
    rejected: 0,
    "escalate-to-human": 0,
  };

  const latestNonAcceptedByCase = new Map<string, ReviewerDecision>();
  for (let i = decisions.length - 1; i >= 0; i -= 1) {
    const decision = decisions[i];
    if (!decision || decision.outcome === "accepted") {
      continue;
    }
    if (!latestNonAcceptedByCase.has(decision.evalCaseId)) {
      latestNonAcceptedByCase.set(decision.evalCaseId, decision);
    }
  }

  const fixtureCandidates = Array.from(latestNonAcceptedByCase.values())
    .reverse()
    .map((decision) => ({
      evalCaseId: decision.evalCaseId,
      action:
        decision.outcome === "escalate-to-human"
          ? ("tighten_policy" as const)
          : ("review_case" as const),
      reason:
        decision.outcome === "corrected"
          ? "reviewer corrected output"
          : decision.outcome === "rejected"
            ? "reviewer rejected output"
            : "reviewer escalated to human",
    }));

  for (const decision of decisions) {
    outcomeCounts[decision.outcome] += 1;
  }

  return {
    totalDecisions: decisions.length,
    outcomeCounts,
    fixtureCandidates,
  };
}
