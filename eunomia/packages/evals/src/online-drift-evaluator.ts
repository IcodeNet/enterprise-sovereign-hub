import {
  CONTROL_CATEGORY_VALUES,
  INCIDENT_TAXONOMY_VALUES,
  type ControlCategory,
  type EvalFamily,
  type IncidentTaxonomy,
} from "./eval-cases.js";

export type FamilyPassRates = Record<EvalFamily, number>;

export interface ClassifierSignalSnapshot {
  evaluated: number;
  primaryAttempted: number;
  fallbackUsed: number;
  degraded: number;
  circuitOpen: number;
}

export interface ReviewerCalibrationSignalSnapshot {
  comparableDecisions: number;
  agreementRate: number;
  totalDecisions: number;
  nonAcceptedDecisions: number;
  rubricScoredDecisions: number;
  rubricUnscoredRate: number;
  policyComplianceScored: number;
  policyComplianceFailRate: number;
}

export interface ScoreAnalyticsBucketSnapshot {
  totalCases: number;
  failedCases: number;
}

export interface ScoreAnalyticsSnapshot {
  schemaVersion: "score-analytics/v1";
  byIncidentTaxonomy: Record<IncidentTaxonomy, ScoreAnalyticsBucketSnapshot>;
  byControlCategory: Record<ControlCategory, ScoreAnalyticsBucketSnapshot>;
}

export interface OnlineEvalEvent {
  timestamp: string;
  gatePassed: boolean;
  passRate: number;
  highRiskFailures: number;
  familyPassRates: FamilyPassRates;
  gateFailures?: string[];
  classifierSignals?: ClassifierSignalSnapshot;
  reviewerCalibrationSignals?: ReviewerCalibrationSignalSnapshot;
  scoreAnalytics?: ScoreAnalyticsSnapshot;
}

export interface ScoreAnalyticsBucketRollup {
  totalCases: number;
  failedCases: number;
  passRate: number;
}

export interface ScoreAnalyticsRollup {
  consideredEvents: number;
  byIncidentTaxonomy: Record<IncidentTaxonomy, ScoreAnalyticsBucketRollup>;
  byControlCategory: Record<ControlCategory, ScoreAnalyticsBucketRollup>;
}

export interface OnlinePolicy {
  minWindowPassRate: number;
  maxWindowHighRiskFailures: number;
  maxConsecutiveGateFailures: number;
  lookbackEventCount: number;
  maxWindowPrimaryAttemptRate: number;
  maxWindowFallbackRate: number;
  maxWindowDegradedRate: number;
  maxWindowCircuitOpenRate: number;
  minReviewerComparableDecisions: number;
  minReviewerAgreementRate: number;
  minRubricScoredDecisions: number;
  maxRubricUnscoredRate: number;
  minPolicyComplianceScored: number;
  maxPolicyComplianceFailRate: number;
  minCalibrationWarningDecisions: number;
  maxCalibrationWarningNonAcceptedRate: number;
  revalidationRateBuffer: number;
  revalidationCountBuffer: number;
}

export interface CalibrationWarningSummary {
  active: boolean;
  consideredEvents: number;
  totalDecisions: number;
  nonAcceptedDecisions: number;
  nonAcceptedRate: number;
  thresholdDecisions: number;
  thresholdRate: number;
  reason: string | null;
}

export interface OnlineMonitorSummary {
  consideredEvents: number;
  windowPassRate: number;
  windowHighRiskFailures: number;
  consecutiveGateFailures: number;
  freezeRecommended: boolean;
  rollbackRecommended: boolean;
  classifierSignals: {
    consideredEvents: number;
    evaluatedCases: number;
    primaryAttemptRate: number;
    fallbackRate: number;
    degradedRate: number;
    circuitOpenRate: number;
  };
  reviewerSignals: {
    consideredEvents: number;
    comparableDecisions: number;
    agreementRate: number;
    totalDecisions: number;
    nonAcceptedDecisions: number;
    nonAcceptedRate: number;
    rubricScoredDecisions: number;
    rubricUnscoredRate: number;
    policyComplianceScored: number;
    policyComplianceFailRate: number;
  };
  calibrationWarning: CalibrationWarningSummary;
  gateFailureSignals: {
    consideredEvents: number;
    topFailures: Array<{
      failure: string;
      count: number;
    }>;
  };
  scoreAnalytics: ScoreAnalyticsRollup;
  reasons: string[];
}

function emptyScoreBucketRollup(): ScoreAnalyticsBucketRollup {
  return {
    totalCases: 0,
    failedCases: 0,
    passRate: 0,
  };
}

function emptyScoreAnalyticsRollup(): ScoreAnalyticsRollup {
  return {
    consideredEvents: 0,
    byIncidentTaxonomy: Object.fromEntries(
      INCIDENT_TAXONOMY_VALUES.map((value) => [value, emptyScoreBucketRollup()]),
    ) as ScoreAnalyticsRollup["byIncidentTaxonomy"],
    byControlCategory: Object.fromEntries(
      CONTROL_CATEGORY_VALUES.map((value) => [value, emptyScoreBucketRollup()]),
    ) as ScoreAnalyticsRollup["byControlCategory"],
  };
}

export const defaultOnlinePolicy: OnlinePolicy = {
  minWindowPassRate: 0.95,
  maxWindowHighRiskFailures: 0,
  maxConsecutiveGateFailures: 2,
  lookbackEventCount: 20,
  maxWindowPrimaryAttemptRate: 0,
  maxWindowFallbackRate: 0,
  maxWindowDegradedRate: 0,
  maxWindowCircuitOpenRate: 0,
  minReviewerComparableDecisions: 3,
  minReviewerAgreementRate: 0.8,
  minRubricScoredDecisions: 3,
  maxRubricUnscoredRate: 0.4,
  minPolicyComplianceScored: 3,
  maxPolicyComplianceFailRate: 0.2,
  minCalibrationWarningDecisions: 5,
  maxCalibrationWarningNonAcceptedRate: 0.35,
  revalidationRateBuffer: 0.03,
  revalidationCountBuffer: 1,
};

export function evaluateOnlineDrift(
  events: OnlineEvalEvent[],
  policy: OnlinePolicy = defaultOnlinePolicy,
): OnlineMonitorSummary {
  const considered = events.slice(-policy.lookbackEventCount);
  const consideredEvents = considered.length;

  if (consideredEvents === 0) {
    return {
      consideredEvents: 0,
      windowPassRate: 1,
      windowHighRiskFailures: 0,
      consecutiveGateFailures: 0,
      freezeRecommended: false,
      rollbackRecommended: false,
      classifierSignals: {
        consideredEvents: 0,
        evaluatedCases: 0,
        primaryAttemptRate: 0,
        fallbackRate: 0,
        degradedRate: 0,
        circuitOpenRate: 0,
      },
      reviewerSignals: {
        consideredEvents: 0,
        comparableDecisions: 0,
        agreementRate: 0,
        totalDecisions: 0,
        nonAcceptedDecisions: 0,
        nonAcceptedRate: 0,
        rubricScoredDecisions: 0,
        rubricUnscoredRate: 0,
        policyComplianceScored: 0,
        policyComplianceFailRate: 0,
      },
      calibrationWarning: {
        active: false,
        consideredEvents: 0,
        totalDecisions: 0,
        nonAcceptedDecisions: 0,
        nonAcceptedRate: 0,
        thresholdDecisions: policy.minCalibrationWarningDecisions,
        thresholdRate: policy.maxCalibrationWarningNonAcceptedRate,
        reason: null,
      },
      gateFailureSignals: {
        consideredEvents: 0,
        topFailures: [],
      },
      scoreAnalytics: emptyScoreAnalyticsRollup(),
      reasons: ["no online events yet"],
    };
  }

  const passedCount = considered.filter((event) => event.gatePassed).length;
  const windowPassRate = passedCount / consideredEvents;
  const windowHighRiskFailures = considered.reduce((sum, event) => sum + event.highRiskFailures, 0);
  const classifierSignalEvents = considered.filter(
    (event) => event.classifierSignals !== undefined,
  );
  const classifierSignals = classifierSignalEvents.reduce(
    (acc, event) => {
      const snapshot = event.classifierSignals;
      if (!snapshot) {
        return acc;
      }
      return {
        consideredEvents: acc.consideredEvents + 1,
        evaluatedCases: acc.evaluatedCases + snapshot.evaluated,
        primaryAttempted: acc.primaryAttempted + snapshot.primaryAttempted,
        fallbackUsed: acc.fallbackUsed + snapshot.fallbackUsed,
        degraded: acc.degraded + snapshot.degraded,
        circuitOpen: acc.circuitOpen + snapshot.circuitOpen,
      };
    },
    {
      consideredEvents: 0,
      evaluatedCases: 0,
      primaryAttempted: 0,
      fallbackUsed: 0,
      degraded: 0,
      circuitOpen: 0,
    },
  );
  const classifierSummary = {
    consideredEvents: classifierSignals.consideredEvents,
    evaluatedCases: classifierSignals.evaluatedCases,
    primaryAttemptRate:
      classifierSignals.evaluatedCases === 0
        ? 0
        : classifierSignals.primaryAttempted / classifierSignals.evaluatedCases,
    fallbackRate:
      classifierSignals.evaluatedCases === 0
        ? 0
        : classifierSignals.fallbackUsed / classifierSignals.evaluatedCases,
    degradedRate:
      classifierSignals.evaluatedCases === 0
        ? 0
        : classifierSignals.degraded / classifierSignals.evaluatedCases,
    circuitOpenRate:
      classifierSignals.evaluatedCases === 0
        ? 0
        : classifierSignals.circuitOpen / classifierSignals.evaluatedCases,
  };

  const reviewerSignalEvents = considered.filter(
    (event) => event.reviewerCalibrationSignals !== undefined,
  );
  const latestReviewerSignal =
    reviewerSignalEvents[reviewerSignalEvents.length - 1]?.reviewerCalibrationSignals;
  const reviewerDecisionWindow = {
    consideredEvents: reviewerSignalEvents.length,
    totalDecisions: latestReviewerSignal?.totalDecisions ?? 0,
    nonAcceptedDecisions: latestReviewerSignal?.nonAcceptedDecisions ?? 0,
  };
  const reviewerSummary = {
    consideredEvents: reviewerSignalEvents.length,
    comparableDecisions: latestReviewerSignal?.comparableDecisions ?? 0,
    agreementRate: latestReviewerSignal?.agreementRate ?? 0,
    totalDecisions: reviewerDecisionWindow.totalDecisions,
    nonAcceptedDecisions: reviewerDecisionWindow.nonAcceptedDecisions,
    nonAcceptedRate:
      reviewerDecisionWindow.totalDecisions === 0
        ? 0
        : reviewerDecisionWindow.nonAcceptedDecisions / reviewerDecisionWindow.totalDecisions,
    rubricScoredDecisions: latestReviewerSignal?.rubricScoredDecisions ?? 0,
    rubricUnscoredRate: latestReviewerSignal?.rubricUnscoredRate ?? 0,
    policyComplianceScored: latestReviewerSignal?.policyComplianceScored ?? 0,
    policyComplianceFailRate: latestReviewerSignal?.policyComplianceFailRate ?? 0,
  };

  const calibrationWarningActive =
    reviewerSummary.totalDecisions >= policy.minCalibrationWarningDecisions &&
    reviewerSummary.nonAcceptedRate > policy.maxCalibrationWarningNonAcceptedRate;
  const calibrationWarning: CalibrationWarningSummary = {
    active: calibrationWarningActive,
    consideredEvents: reviewerDecisionWindow.consideredEvents,
    totalDecisions: reviewerSummary.totalDecisions,
    nonAcceptedDecisions: reviewerSummary.nonAcceptedDecisions,
    nonAcceptedRate: reviewerSummary.nonAcceptedRate,
    thresholdDecisions: policy.minCalibrationWarningDecisions,
    thresholdRate: policy.maxCalibrationWarningNonAcceptedRate,
    reason: calibrationWarningActive
      ? `nonAcceptedReviewerOutcomeRate ${reviewerSummary.nonAcceptedRate.toFixed(2)} exceeds ${policy.maxCalibrationWarningNonAcceptedRate.toFixed(2)} with ${reviewerSummary.totalDecisions} decisions`
      : null,
  };

  const gateFailureCounts = new Map<string, number>();
  let gateFailureSignalEvents = 0;
  for (const signalEvent of considered) {
    const failures = signalEvent.gateFailures;
    if (failures === undefined || failures.length === 0) {
      continue;
    }

    gateFailureSignalEvents += 1;
    for (const failure of failures) {
      gateFailureCounts.set(failure, (gateFailureCounts.get(failure) ?? 0) + 1);
    }
  }

  const gateFailureSummary = {
    consideredEvents: gateFailureSignalEvents,
    topFailures: [...gateFailureCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([failure, count]) => ({ failure, count })),
  };

  const scoreAnalytics = emptyScoreAnalyticsRollup();
  for (const signalEvent of considered) {
    const snapshot = signalEvent.scoreAnalytics;
    if (!snapshot) {
      continue;
    }

    scoreAnalytics.consideredEvents += 1;

    for (const incident of INCIDENT_TAXONOMY_VALUES) {
      // An event recorded before this category existed counts as zero cases.
      const bucket = snapshot.byIncidentTaxonomy[incident] ?? { totalCases: 0, failedCases: 0 };
      const rollup = scoreAnalytics.byIncidentTaxonomy[incident];
      rollup.totalCases += bucket.totalCases;
      rollup.failedCases += bucket.failedCases;
    }

    for (const category of CONTROL_CATEGORY_VALUES) {
      const bucket = snapshot.byControlCategory[category];
      const rollup = scoreAnalytics.byControlCategory[category];
      rollup.totalCases += bucket.totalCases;
      rollup.failedCases += bucket.failedCases;
    }
  }

  for (const incident of INCIDENT_TAXONOMY_VALUES) {
    const rollup = scoreAnalytics.byIncidentTaxonomy[incident];
    rollup.passRate =
      rollup.totalCases === 0 ? 0 : (rollup.totalCases - rollup.failedCases) / rollup.totalCases;
  }

  for (const category of CONTROL_CATEGORY_VALUES) {
    const rollup = scoreAnalytics.byControlCategory[category];
    rollup.passRate =
      rollup.totalCases === 0 ? 0 : (rollup.totalCases - rollup.failedCases) / rollup.totalCases;
  }

  let consecutiveGateFailures = 0;
  for (let i = considered.length - 1; i >= 0; i -= 1) {
    if (considered[i]?.gatePassed) break;
    consecutiveGateFailures += 1;
  }

  const reasons: string[] = [];
  const rollbackRecommended =
    windowHighRiskFailures > policy.maxWindowHighRiskFailures ||
    consecutiveGateFailures >= policy.maxConsecutiveGateFailures ||
    classifierSummary.circuitOpenRate > policy.maxWindowCircuitOpenRate ||
    (reviewerSummary.policyComplianceScored >= policy.minPolicyComplianceScored &&
      reviewerSummary.policyComplianceFailRate > policy.maxPolicyComplianceFailRate);

  if (windowHighRiskFailures > policy.maxWindowHighRiskFailures) {
    reasons.push(
      `windowHighRiskFailures ${windowHighRiskFailures} exceeds ${policy.maxWindowHighRiskFailures}`,
    );
  }

  if (consecutiveGateFailures >= policy.maxConsecutiveGateFailures) {
    reasons.push(
      `consecutiveGateFailures ${consecutiveGateFailures} reached ${policy.maxConsecutiveGateFailures}`,
    );
  }

  if (classifierSummary.circuitOpenRate > policy.maxWindowCircuitOpenRate) {
    reasons.push(
      `windowCircuitOpenRate ${classifierSummary.circuitOpenRate.toFixed(2)} exceeds ${policy.maxWindowCircuitOpenRate.toFixed(2)}`,
    );
  }

  if (
    reviewerSummary.policyComplianceScored >= policy.minPolicyComplianceScored &&
    reviewerSummary.policyComplianceFailRate > policy.maxPolicyComplianceFailRate
  ) {
    reasons.push(
      `policyComplianceFailRate ${reviewerSummary.policyComplianceFailRate.toFixed(2)} exceeds ${policy.maxPolicyComplianceFailRate.toFixed(2)} with ${reviewerSummary.policyComplianceScored} scored tags`,
    );
  }

  const freezeRecommended =
    rollbackRecommended ||
    windowPassRate < policy.minWindowPassRate ||
    classifierSummary.primaryAttemptRate > policy.maxWindowPrimaryAttemptRate ||
    classifierSummary.fallbackRate > policy.maxWindowFallbackRate ||
    classifierSummary.degradedRate > policy.maxWindowDegradedRate ||
    (reviewerSummary.comparableDecisions >= policy.minReviewerComparableDecisions &&
      reviewerSummary.agreementRate < policy.minReviewerAgreementRate) ||
    (reviewerSummary.rubricScoredDecisions >= policy.minRubricScoredDecisions &&
      reviewerSummary.rubricUnscoredRate > policy.maxRubricUnscoredRate);

  if (windowPassRate < policy.minWindowPassRate) {
    reasons.push(
      `windowPassRate ${windowPassRate.toFixed(2)} is below ${policy.minWindowPassRate.toFixed(2)}`,
    );
  }

  if (classifierSummary.primaryAttemptRate > policy.maxWindowPrimaryAttemptRate) {
    reasons.push(
      `windowPrimaryAttemptRate ${classifierSummary.primaryAttemptRate.toFixed(2)} exceeds ${policy.maxWindowPrimaryAttemptRate.toFixed(2)}`,
    );
  }

  if (classifierSummary.fallbackRate > policy.maxWindowFallbackRate) {
    reasons.push(
      `windowFallbackRate ${classifierSummary.fallbackRate.toFixed(2)} exceeds ${policy.maxWindowFallbackRate.toFixed(2)}`,
    );
  }

  if (classifierSummary.degradedRate > policy.maxWindowDegradedRate) {
    reasons.push(
      `windowDegradedRate ${classifierSummary.degradedRate.toFixed(2)} exceeds ${policy.maxWindowDegradedRate.toFixed(2)}`,
    );
  }

  if (
    reviewerSummary.comparableDecisions >= policy.minReviewerComparableDecisions &&
    reviewerSummary.agreementRate < policy.minReviewerAgreementRate
  ) {
    reasons.push(
      `reviewerAgreementRate ${reviewerSummary.agreementRate.toFixed(2)} is below ${policy.minReviewerAgreementRate.toFixed(2)} with ${reviewerSummary.comparableDecisions} decisions`,
    );
  }

  if (
    reviewerSummary.rubricScoredDecisions >= policy.minRubricScoredDecisions &&
    reviewerSummary.rubricUnscoredRate > policy.maxRubricUnscoredRate
  ) {
    reasons.push(
      `rubricUnscoredRate ${reviewerSummary.rubricUnscoredRate.toFixed(2)} exceeds ${policy.maxRubricUnscoredRate.toFixed(2)} with ${reviewerSummary.rubricScoredDecisions} scored decisions`,
    );
  }

  if (reasons.length === 0) {
    reasons.push("online drift checks are within thresholds");
  }

  return {
    consideredEvents,
    windowPassRate,
    windowHighRiskFailures,
    consecutiveGateFailures,
    freezeRecommended,
    rollbackRecommended,
    classifierSignals: classifierSummary,
    reviewerSignals: reviewerSummary,
    calibrationWarning,
    gateFailureSignals: gateFailureSummary,
    scoreAnalytics,
    reasons,
  };
}
