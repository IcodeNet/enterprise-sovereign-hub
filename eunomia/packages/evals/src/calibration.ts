import type { EvalCase, EvalFamily, RiskTier } from "./eval-cases.js";
import type { EvalSummary } from "./suite.js";
import type { ReviewerDecision, ReviewerOutcome } from "./review-queue.js";

export interface ReviewerCalibrationBucketSummary {
  comparableDecisions: number;
  agreementCount: number;
  disagreementCount: number;
  agreementRate: number;
}

export type ReviewerCalibrationMismatchKind = "eval_false_positive" | "eval_false_negative";
export type ReviewerRubricDimension = "clarity" | "groundedness" | "policy_compliance";
export type ReviewerRubricOutcome = "pass" | "fail" | "flag";

export interface ReviewerCalibrationRubricSignals {
  decisionsWithNotes: number;
  scoredDecisions: number;
  unscoredDecisions: number;
  byDimension: Record<ReviewerRubricDimension, Record<ReviewerRubricOutcome, number>>;
}

export interface ReviewerCalibrationDisagreement {
  evalCaseId: string;
  evalFamily: EvalFamily;
  riskTier: RiskTier;
  evalPassed: boolean;
  reviewerOutcome: ReviewerOutcome;
  mismatchKind: ReviewerCalibrationMismatchKind;
}

export interface ReviewerCalibrationSummary {
  comparableDecisions: number;
  agreementCount: number;
  disagreementCount: number;
  agreementRate: number;
  disagreements: ReviewerCalibrationDisagreement[];
  byEvalFamily: Record<EvalFamily, ReviewerCalibrationBucketSummary>;
  byRiskTier: Record<RiskTier, ReviewerCalibrationBucketSummary>;
  mismatchKinds: Record<ReviewerCalibrationMismatchKind, number>;
  rubricSignals: ReviewerCalibrationRubricSignals;
}

interface RubricExtraction {
  scored: boolean;
  dimensionOutcomes: Array<{ dimension: ReviewerRubricDimension; outcome: ReviewerRubricOutcome }>;
}

const rubricPattern = /(clarity|groundedness|policy_compliance)\s*[:=]\s*(pass|fail|flag)\b/g;

function reviewerAgreesWithEval(evalPassed: boolean, reviewerOutcome: ReviewerOutcome): boolean {
  if (evalPassed) {
    return reviewerOutcome === "accepted";
  }

  return reviewerOutcome !== "accepted";
}

function latestDecisionByCase(decisions: ReviewerDecision[]): Map<string, ReviewerDecision> {
  const map = new Map<string, ReviewerDecision>();
  for (const decision of decisions) {
    const previous = map.get(decision.evalCaseId);
    if (previous === undefined || decision.timestamp >= previous.timestamp) {
      map.set(decision.evalCaseId, decision);
    }
  }
  return map;
}

function createBucket(): ReviewerCalibrationBucketSummary {
  return {
    comparableDecisions: 0,
    agreementCount: 0,
    disagreementCount: 0,
    agreementRate: 0,
  };
}

function updateBucket(bucket: ReviewerCalibrationBucketSummary, agrees: boolean): void {
  bucket.comparableDecisions += 1;
  if (agrees) {
    bucket.agreementCount += 1;
  }
}

function finalizeBucket(bucket: ReviewerCalibrationBucketSummary): void {
  bucket.disagreementCount = bucket.comparableDecisions - bucket.agreementCount;
  bucket.agreementRate =
    bucket.comparableDecisions === 0 ? 0 : bucket.agreementCount / bucket.comparableDecisions;
}

function mismatchKind(evalPassed: boolean): ReviewerCalibrationMismatchKind {
  return evalPassed ? "eval_false_positive" : "eval_false_negative";
}

function emptyRubricSignals(): ReviewerCalibrationRubricSignals {
  return {
    decisionsWithNotes: 0,
    scoredDecisions: 0,
    unscoredDecisions: 0,
    byDimension: {
      clarity: { pass: 0, fail: 0, flag: 0 },
      groundedness: { pass: 0, fail: 0, flag: 0 },
      policy_compliance: { pass: 0, fail: 0, flag: 0 },
    },
  };
}

function extractRubricOutcomes(notes: string): RubricExtraction {
  const normalized = notes.toLowerCase();
  const dimensionOutcomes: RubricExtraction["dimensionOutcomes"] = [];

  const explicitMatches = normalized.matchAll(rubricPattern);
  for (const match of explicitMatches) {
    const dimension = match[1] as ReviewerRubricDimension;
    const outcome = match[2] as ReviewerRubricOutcome;
    dimensionOutcomes.push({ dimension, outcome });
  }

  return {
    scored: dimensionOutcomes.length > 0,
    dimensionOutcomes,
  };
}

export function summarizeReviewerCalibration(
  summary: EvalSummary,
  decisions: ReviewerDecision[],
  cases: EvalCase[],
): ReviewerCalibrationSummary {
  const evalResultByCase = new Map(summary.results.map((result) => [result.id, result]));
  const caseById = new Map(cases.map((evalCase) => [evalCase.id, evalCase]));
  const latestByCase = latestDecisionByCase(decisions);

  const byEvalFamily: ReviewerCalibrationSummary["byEvalFamily"] = {
    retrieval: createBucket(),
    answer: createBucket(),
    "tool-use": createBucket(),
    trace: createBucket(),
  };

  const byRiskTier: ReviewerCalibrationSummary["byRiskTier"] = {
    low: createBucket(),
    medium: createBucket(),
    high: createBucket(),
  };

  const mismatchKinds: ReviewerCalibrationSummary["mismatchKinds"] = {
    eval_false_positive: 0,
    eval_false_negative: 0,
  };

  const rubricSignals = emptyRubricSignals();

  let comparableDecisions = 0;
  let agreementCount = 0;
  const disagreements: ReviewerCalibrationDisagreement[] = [];

  for (const decision of latestByCase.values()) {
    const evalResult = evalResultByCase.get(decision.evalCaseId);
    const evalCase = caseById.get(decision.evalCaseId);
    if (evalResult === undefined || evalCase === undefined) {
      continue;
    }

    if (evalResult.outcome === "infra_error") {
      continue;
    }

    comparableDecisions += 1;
    const agrees = reviewerAgreesWithEval(evalResult.passed, decision.outcome);
    if (agrees) {
      agreementCount += 1;
    }

    updateBucket(byEvalFamily[evalCase.evalFamily], agrees);
    updateBucket(byRiskTier[evalCase.riskTier], agrees);

    if (decision.notes && decision.notes.trim().length > 0) {
      rubricSignals.decisionsWithNotes += 1;
      const extracted = extractRubricOutcomes(decision.notes);
      if (extracted.scored) {
        rubricSignals.scoredDecisions += 1;
        for (const rubricSignal of extracted.dimensionOutcomes) {
          rubricSignals.byDimension[rubricSignal.dimension][rubricSignal.outcome] += 1;
        }
      } else {
        rubricSignals.unscoredDecisions += 1;
      }
    }

    if (agrees) {
      continue;
    }

    const kind = mismatchKind(evalResult.passed);
    mismatchKinds[kind] += 1;

    disagreements.push({
      evalCaseId: decision.evalCaseId,
      evalFamily: evalCase.evalFamily,
      riskTier: evalCase.riskTier,
      evalPassed: evalResult.passed,
      reviewerOutcome: decision.outcome,
      mismatchKind: kind,
    });
  }

  const disagreementCount = comparableDecisions - agreementCount;
  const agreementRate = comparableDecisions === 0 ? 0 : agreementCount / comparableDecisions;

  for (const bucket of Object.values(byEvalFamily)) {
    finalizeBucket(bucket);
  }
  for (const bucket of Object.values(byRiskTier)) {
    finalizeBucket(bucket);
  }

  return {
    comparableDecisions,
    agreementCount,
    disagreementCount,
    agreementRate,
    disagreements,
    byEvalFamily,
    byRiskTier,
    mismatchKinds,
    rubricSignals,
  };
}
