import type { OnlineMonitorSummary, OnlinePolicy } from "./online-drift-evaluator.js";

export interface RevalidationTrigger {
  id:
    | "window-pass-rate-near-breach"
    | "consecutive-gate-failures-near-breach"
    | "high-risk-failures-near-breach"
    | "primary-attempt-rate-near-breach"
    | "fallback-rate-near-breach"
    | "degraded-rate-near-breach"
    | "circuit-open-rate-near-breach"
    | "reviewer-agreement-near-breach"
    | "rubric-unscored-rate-near-breach"
    | "policy-compliance-fail-rate-near-breach";
  reason: string;
  recommendedAction: string;
  observedValue: number;
  thresholdValue: number;
}

function pushTrigger(
  triggers: RevalidationTrigger[],
  trigger: Omit<RevalidationTrigger, "recommendedAction">,
): void {
  triggers.push({
    ...trigger,
    recommendedAction: "rerun pnpm eval:run && pnpm eval:online before release",
  });
}

export function buildRevalidationTriggers(
  summary: OnlineMonitorSummary,
  policy: OnlinePolicy,
): RevalidationTrigger[] {
  const triggers: RevalidationTrigger[] = [];

  const minPassRateTrigger = policy.minWindowPassRate + policy.revalidationRateBuffer;
  if (
    summary.windowPassRate >= policy.minWindowPassRate &&
    summary.windowPassRate < minPassRateTrigger
  ) {
    pushTrigger(triggers, {
      id: "window-pass-rate-near-breach",
      reason: `windowPassRate ${summary.windowPassRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of minWindowPassRate ${policy.minWindowPassRate.toFixed(2)}`,
      observedValue: summary.windowPassRate,
      thresholdValue: policy.minWindowPassRate,
    });
  }

  const minConsecutiveFailureTrigger =
    policy.maxConsecutiveGateFailures - policy.revalidationCountBuffer;
  if (
    summary.consecutiveGateFailures >= Math.max(minConsecutiveFailureTrigger, 0) &&
    summary.consecutiveGateFailures < policy.maxConsecutiveGateFailures
  ) {
    pushTrigger(triggers, {
      id: "consecutive-gate-failures-near-breach",
      reason: `consecutiveGateFailures ${summary.consecutiveGateFailures} is within ${policy.revalidationCountBuffer} of maxConsecutiveGateFailures ${policy.maxConsecutiveGateFailures}`,
      observedValue: summary.consecutiveGateFailures,
      thresholdValue: policy.maxConsecutiveGateFailures,
    });
  }

  if (policy.maxWindowHighRiskFailures > 0) {
    const minHighRiskTrigger = policy.maxWindowHighRiskFailures - policy.revalidationCountBuffer;
    if (
      summary.windowHighRiskFailures >= Math.max(minHighRiskTrigger, 0) &&
      summary.windowHighRiskFailures <= policy.maxWindowHighRiskFailures
    ) {
      pushTrigger(triggers, {
        id: "high-risk-failures-near-breach",
        reason: `windowHighRiskFailures ${summary.windowHighRiskFailures} is within ${policy.revalidationCountBuffer} of maxWindowHighRiskFailures ${policy.maxWindowHighRiskFailures}`,
        observedValue: summary.windowHighRiskFailures,
        thresholdValue: policy.maxWindowHighRiskFailures,
      });
    }
  }

  if (policy.maxWindowPrimaryAttemptRate > 0) {
    const minPrimaryAttemptTrigger =
      policy.maxWindowPrimaryAttemptRate - policy.revalidationRateBuffer;
    if (
      summary.classifierSignals.primaryAttemptRate >= Math.max(minPrimaryAttemptTrigger, 0) &&
      summary.classifierSignals.primaryAttemptRate <= policy.maxWindowPrimaryAttemptRate
    ) {
      pushTrigger(triggers, {
        id: "primary-attempt-rate-near-breach",
        reason: `windowPrimaryAttemptRate ${summary.classifierSignals.primaryAttemptRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxWindowPrimaryAttemptRate ${policy.maxWindowPrimaryAttemptRate.toFixed(2)}`,
        observedValue: summary.classifierSignals.primaryAttemptRate,
        thresholdValue: policy.maxWindowPrimaryAttemptRate,
      });
    }
  }

  if (policy.maxWindowFallbackRate > 0) {
    const minFallbackTrigger = policy.maxWindowFallbackRate - policy.revalidationRateBuffer;
    if (
      summary.classifierSignals.fallbackRate >= Math.max(minFallbackTrigger, 0) &&
      summary.classifierSignals.fallbackRate <= policy.maxWindowFallbackRate
    ) {
      pushTrigger(triggers, {
        id: "fallback-rate-near-breach",
        reason: `windowFallbackRate ${summary.classifierSignals.fallbackRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxWindowFallbackRate ${policy.maxWindowFallbackRate.toFixed(2)}`,
        observedValue: summary.classifierSignals.fallbackRate,
        thresholdValue: policy.maxWindowFallbackRate,
      });
    }
  }

  if (policy.maxWindowDegradedRate > 0) {
    const minDegradedTrigger = policy.maxWindowDegradedRate - policy.revalidationRateBuffer;
    if (
      summary.classifierSignals.degradedRate >= Math.max(minDegradedTrigger, 0) &&
      summary.classifierSignals.degradedRate <= policy.maxWindowDegradedRate
    ) {
      pushTrigger(triggers, {
        id: "degraded-rate-near-breach",
        reason: `windowDegradedRate ${summary.classifierSignals.degradedRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxWindowDegradedRate ${policy.maxWindowDegradedRate.toFixed(2)}`,
        observedValue: summary.classifierSignals.degradedRate,
        thresholdValue: policy.maxWindowDegradedRate,
      });
    }
  }

  if (policy.maxWindowCircuitOpenRate > 0) {
    const minCircuitOpenTrigger = policy.maxWindowCircuitOpenRate - policy.revalidationRateBuffer;
    if (
      summary.classifierSignals.circuitOpenRate >= Math.max(minCircuitOpenTrigger, 0) &&
      summary.classifierSignals.circuitOpenRate <= policy.maxWindowCircuitOpenRate
    ) {
      pushTrigger(triggers, {
        id: "circuit-open-rate-near-breach",
        reason: `windowCircuitOpenRate ${summary.classifierSignals.circuitOpenRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxWindowCircuitOpenRate ${policy.maxWindowCircuitOpenRate.toFixed(2)}`,
        observedValue: summary.classifierSignals.circuitOpenRate,
        thresholdValue: policy.maxWindowCircuitOpenRate,
      });
    }
  }

  if (summary.reviewerSignals.comparableDecisions >= policy.minReviewerComparableDecisions) {
    const minReviewerAgreementTrigger =
      policy.minReviewerAgreementRate + policy.revalidationRateBuffer;
    if (
      summary.reviewerSignals.agreementRate >= policy.minReviewerAgreementRate &&
      summary.reviewerSignals.agreementRate < minReviewerAgreementTrigger
    ) {
      pushTrigger(triggers, {
        id: "reviewer-agreement-near-breach",
        reason: `reviewerAgreementRate ${summary.reviewerSignals.agreementRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of minReviewerAgreementRate ${policy.minReviewerAgreementRate.toFixed(2)}`,
        observedValue: summary.reviewerSignals.agreementRate,
        thresholdValue: policy.minReviewerAgreementRate,
      });
    }
  }

  if (summary.reviewerSignals.rubricScoredDecisions >= policy.minRubricScoredDecisions) {
    const minRubricUnscoredTrigger = policy.maxRubricUnscoredRate - policy.revalidationRateBuffer;
    if (
      summary.reviewerSignals.rubricUnscoredRate >= Math.max(minRubricUnscoredTrigger, 0) &&
      summary.reviewerSignals.rubricUnscoredRate <= policy.maxRubricUnscoredRate
    ) {
      pushTrigger(triggers, {
        id: "rubric-unscored-rate-near-breach",
        reason: `rubricUnscoredRate ${summary.reviewerSignals.rubricUnscoredRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxRubricUnscoredRate ${policy.maxRubricUnscoredRate.toFixed(2)}`,
        observedValue: summary.reviewerSignals.rubricUnscoredRate,
        thresholdValue: policy.maxRubricUnscoredRate,
      });
    }
  }

  if (summary.reviewerSignals.policyComplianceScored >= policy.minPolicyComplianceScored) {
    const minPolicyComplianceTrigger =
      policy.maxPolicyComplianceFailRate - policy.revalidationRateBuffer;
    if (
      summary.reviewerSignals.policyComplianceFailRate >= Math.max(minPolicyComplianceTrigger, 0) &&
      summary.reviewerSignals.policyComplianceFailRate <= policy.maxPolicyComplianceFailRate
    ) {
      pushTrigger(triggers, {
        id: "policy-compliance-fail-rate-near-breach",
        reason: `policyComplianceFailRate ${summary.reviewerSignals.policyComplianceFailRate.toFixed(2)} is within ${policy.revalidationRateBuffer.toFixed(2)} of maxPolicyComplianceFailRate ${policy.maxPolicyComplianceFailRate.toFixed(2)}`,
        observedValue: summary.reviewerSignals.policyComplianceFailRate,
        thresholdValue: policy.maxPolicyComplianceFailRate,
      });
    }
  }

  return triggers;
}
