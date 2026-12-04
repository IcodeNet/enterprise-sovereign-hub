import type { EvalRunLogRecord } from "./run-log.js";
import type { ReviewerDecision, ReviewerOutcome } from "./review-queue.js";

export type ReviewerDivergenceState = "agree" | "diverge" | "unsupported" | "unscoreable";

export interface ReviewerDivergenceItem {
  evalCaseId: string;
  state: ReviewerDivergenceState;
  reason:
    | "agreement"
    | "outcome_mismatch"
    | "missing_automated_result"
    | "pending_reviewer_not_stale"
    | "stale_pending_reviewer";
  evalPassed: boolean | null;
  reviewerOutcome: ReviewerOutcome | null;
  decisionTimestamp: string | null;
}

export interface ReviewerDivergenceSummary {
  totalLatestDecisions: number;
  comparableDecisions: number;
  agreementCount: number;
  divergenceCount: number;
  unsupportedCount: number;
  unscoreableCount: number;
  staleUnscoreableCount: number;
  unsupportedMissingAutomatedResultCount: number;
  pendingReviewerCount: number;
  divergenceRate: number;
  items: ReviewerDivergenceItem[];
}

function latestDecisionByCase(decisions: ReviewerDecision[]): Map<string, ReviewerDecision> {
  const latest = new Map<string, ReviewerDecision>();
  for (const decision of decisions) {
    const previous = latest.get(decision.evalCaseId);
    if (previous === undefined || decision.timestamp >= previous.timestamp) {
      latest.set(decision.evalCaseId, decision);
    }
  }
  return latest;
}

function reviewerAgreesWithEval(evalPassed: boolean, reviewerOutcome: ReviewerOutcome): boolean {
  if (evalPassed) {
    return reviewerOutcome === "accepted";
  }
  return reviewerOutcome !== "accepted";
}

function safeEpochMillis(value: string): number | null {
  const epoch = Date.parse(value);
  if (Number.isNaN(epoch)) {
    return null;
  }
  return epoch;
}

export function detectReviewerDivergence(params: {
  runLogRecord: EvalRunLogRecord;
  reviewerDecisions: ReviewerDecision[];
  nowIso: string;
  staleAfterHours: number;
}): ReviewerDivergenceSummary {
  const { runLogRecord, reviewerDecisions, nowIso, staleAfterHours } = params;
  const latestByCase = latestDecisionByCase(reviewerDecisions);
  const resultByCase = new Map(runLogRecord.results.map((result) => [result.id, result]));
  const runTimestampMillis =
    safeEpochMillis(runLogRecord.timestamp) ?? safeEpochMillis(nowIso) ?? 0;
  const nowMillis = safeEpochMillis(nowIso) ?? runTimestampMillis;
  const staleThresholdMillis = Math.max(0, staleAfterHours) * 60 * 60 * 1000;

  const items: ReviewerDivergenceItem[] = [];
  let comparableDecisions = 0;
  let agreementCount = 0;
  let divergenceCount = 0;
  let unsupportedCount = 0;
  let unscoreableCount = 0;
  let staleUnscoreableCount = 0;
  let unsupportedMissingAutomatedResultCount = 0;
  let pendingReviewerCount = 0;

  for (const decision of latestByCase.values()) {
    const autoResult = resultByCase.get(decision.evalCaseId);
    if (!autoResult) {
      unsupportedCount += 1;
      unsupportedMissingAutomatedResultCount += 1;
      items.push({
        evalCaseId: decision.evalCaseId,
        state: "unsupported",
        reason: "missing_automated_result",
        evalPassed: null,
        reviewerOutcome: decision.outcome,
        decisionTimestamp: decision.timestamp,
      });
      continue;
    }

    comparableDecisions += 1;
    const agrees = reviewerAgreesWithEval(autoResult.passed, decision.outcome);
    if (agrees) {
      agreementCount += 1;
      items.push({
        evalCaseId: decision.evalCaseId,
        state: "agree",
        reason: "agreement",
        evalPassed: autoResult.passed,
        reviewerOutcome: decision.outcome,
        decisionTimestamp: decision.timestamp,
      });
      continue;
    }

    divergenceCount += 1;
    items.push({
      evalCaseId: decision.evalCaseId,
      state: "diverge",
      reason: "outcome_mismatch",
      evalPassed: autoResult.passed,
      reviewerOutcome: decision.outcome,
      decisionTimestamp: decision.timestamp,
    });
  }

  for (const autoResult of runLogRecord.results) {
    if (autoResult.passed) {
      continue;
    }
    if (latestByCase.has(autoResult.id)) {
      continue;
    }

    const stale = nowMillis - runTimestampMillis >= staleThresholdMillis;
    if (stale) {
      unscoreableCount += 1;
      staleUnscoreableCount += 1;
      items.push({
        evalCaseId: autoResult.id,
        state: "unscoreable",
        reason: "stale_pending_reviewer",
        evalPassed: autoResult.passed,
        reviewerOutcome: null,
        decisionTimestamp: null,
      });
      continue;
    }

    unsupportedCount += 1;
    pendingReviewerCount += 1;
    items.push({
      evalCaseId: autoResult.id,
      state: "unsupported",
      reason: "pending_reviewer_not_stale",
      evalPassed: autoResult.passed,
      reviewerOutcome: null,
      decisionTimestamp: null,
    });
  }

  return {
    totalLatestDecisions: latestByCase.size,
    comparableDecisions,
    agreementCount,
    divergenceCount,
    unsupportedCount,
    unscoreableCount,
    staleUnscoreableCount,
    unsupportedMissingAutomatedResultCount,
    pendingReviewerCount,
    divergenceRate: comparableDecisions === 0 ? 0 : divergenceCount / comparableDecisions,
    items,
  };
}
