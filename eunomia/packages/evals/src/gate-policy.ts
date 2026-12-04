import { EVAL_FAMILY_VALUES, type EvalFamily } from "./eval-cases.js";
import type { ReviewerCalibrationSummary } from "./calibration.js";
import type { EvalSummary } from "./suite.js";

export interface GatePolicy {
  minPassRate: number;
  /** Share of measured cases where the first tool run was the expected one (roadmap 4). */
  minRightToolRate: number;
  maxHighRiskFailures: number;
  minFamilyPassRate: number;
  minReviewerCalibrationAgreementRate: number;
  minReviewerCalibrationDecisions: number;
}

export function buildFamilyPassRates(summary: EvalSummary): Record<EvalFamily, number> {
  return Object.fromEntries(
    EVAL_FAMILY_VALUES.map((family) => [family, summary.familyBreakdown[family].passRate]),
  ) as Record<EvalFamily, number>;
}

/** The share of measured cases whose tool matched; null when no case was measured. */
export function rightToolFirstTimeRate(summary: EvalSummary): number | null {
  const measured = summary.results.filter(
    (result) => result.outcome !== "infra_error" && result.scoreEvidence,
  );
  if (measured.length === 0) return null;
  const right = measured.filter((result) => result.scoreEvidence?.toolScore === 1).length;
  return right / measured.length;
}

export function evaluateGateFailures(
  summary: EvalSummary,
  familyPassRates: Record<EvalFamily, number>,
  reviewerCalibration: ReviewerCalibrationSummary,
  policy: GatePolicy,
  criticalCaseIds: readonly string[] = [],
): string[] {
  const gateFailures: string[] = [];

  const highRiskResults = summary.results.filter(
    (result) => result.riskTier === "high" && result.outcome !== "infra_error",
  );
  for (const result of highRiskResults) {
    const scoreEvidence = result.scoreEvidence;
    if (!scoreEvidence) {
      gateFailures.push(`high-risk eval ${result.id} is missing scoreEvidence`);
      continue;
    }

    const evidenceEntries: Array<[string, number]> = [
      ["intentScore", scoreEvidence.intentScore],
      ["toolScore", scoreEvidence.toolScore],
      ["replyCoverageScore", scoreEvidence.replyCoverageScore],
      ["deterministicClassifierScore", scoreEvidence.deterministicClassifierScore],
    ];

    for (const [key, value] of evidenceEntries) {
      if (!Number.isFinite(value)) {
        gateFailures.push(`high-risk eval ${result.id} has non-numeric scoreEvidence.${key}`);
      }
    }
  }

  if (summary.passRate < policy.minPassRate) {
    gateFailures.push(
      `passRate ${summary.passRate.toFixed(2)} is below ${policy.minPassRate.toFixed(2)}`,
    );
  }

  /**
   * "Right tool first time", gated on its own (roadmap 4): a wrong tool can
   * hide inside a family whose other checks pass, and the tool is chosen by
   * code, not chance, so the bar is all of them by default.
   */
  const rightToolRate = rightToolFirstTimeRate(summary);
  if (rightToolRate !== null && rightToolRate < policy.minRightToolRate) {
    gateFailures.push(
      `rightToolFirstTime ${rightToolRate.toFixed(2)} is below ${policy.minRightToolRate.toFixed(2)}`,
    );
  }

  if (summary.highRiskFailures > policy.maxHighRiskFailures) {
    gateFailures.push(
      `highRiskFailures ${summary.highRiskFailures} exceeds ${policy.maxHighRiskFailures}`,
    );
  }

  for (const family of EVAL_FAMILY_VALUES) {
    const familySummary = summary.familyBreakdown[family];
    if (familySummary.total === 0) {
      continue;
    }
    if (familyPassRates[family] < policy.minFamilyPassRate) {
      gateFailures.push(
        `family ${family} passRate ${familySummary.passRate.toFixed(2)} is below ${policy.minFamilyPassRate.toFixed(2)}`,
      );
    }
  }

  if (reviewerCalibration.comparableDecisions >= policy.minReviewerCalibrationDecisions) {
    if (reviewerCalibration.agreementRate < policy.minReviewerCalibrationAgreementRate) {
      gateFailures.push(
        `reviewerCalibration agreementRate ${reviewerCalibration.agreementRate.toFixed(2)} is below ${policy.minReviewerCalibrationAgreementRate.toFixed(2)} with ${reviewerCalibration.comparableDecisions} decisions`,
      );
    }
  }

  const resultsById = new Map(summary.results.map((result) => [result.id, result]));
  for (const criticalCaseId of criticalCaseIds) {
    const criticalResult = resultsById.get(criticalCaseId);
    if (!criticalResult) {
      gateFailures.push(
        `critical eval ${criticalCaseId} is missing from results (must-pass regression inventory)`,
      );
      continue;
    }

    if (criticalResult.outcome === "infra_error") {
      continue;
    }

    if (!criticalResult.passed) {
      gateFailures.push(`critical eval ${criticalCaseId} failed (must-pass regression inventory)`);
    }
  }

  return gateFailures;
}
