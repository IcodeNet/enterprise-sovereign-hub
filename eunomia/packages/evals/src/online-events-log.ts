import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  CONTROL_CATEGORY_VALUES,
  EVAL_FAMILY_VALUES,
  INCIDENT_TAXONOMY_VALUES,
  type EvalFamily,
} from "./eval-cases.js";
import type { OnlineEvalEvent, ScoreAnalyticsBucketSnapshot } from "./online-drift-evaluator.js";
import { isSchemaId } from "./schema-ids.js";

export interface OnlineEventsReadResult {
  events: OnlineEvalEvent[];
  invalidLineCount: number;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isUnitRate(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

function isFamilyPassRates(value: unknown): value is Record<EvalFamily, number> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  return EVAL_FAMILY_VALUES.every(
    (family) => typeof (value as Record<EvalFamily, unknown>)[family] === "number",
  );
}

function isClassifierSignals(
  value: unknown,
): value is NonNullable<OnlineEvalEvent["classifierSignals"]> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const signals = value as Record<string, unknown>;
  return (
    typeof signals.evaluated === "number" &&
    typeof signals.primaryAttempted === "number" &&
    typeof signals.fallbackUsed === "number" &&
    typeof signals.degraded === "number" &&
    typeof signals.circuitOpen === "number"
  );
}

function isReviewerCalibrationSignals(
  value: unknown,
): value is NonNullable<OnlineEvalEvent["reviewerCalibrationSignals"]> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const signals = value as Record<string, unknown>;

  const totalDecisions = signals.totalDecisions;
  const comparableDecisions = signals.comparableDecisions;
  const nonAcceptedDecisions = signals.nonAcceptedDecisions;

  return (
    isNonNegativeInteger(comparableDecisions) &&
    isUnitRate(signals.agreementRate) &&
    isNonNegativeInteger(totalDecisions) &&
    isNonNegativeInteger(nonAcceptedDecisions) &&
    comparableDecisions <= totalDecisions &&
    nonAcceptedDecisions <= totalDecisions &&
    isNonNegativeInteger(signals.rubricScoredDecisions) &&
    isUnitRate(signals.rubricUnscoredRate) &&
    isNonNegativeInteger(signals.policyComplianceScored) &&
    isUnitRate(signals.policyComplianceFailRate)
  );
}

function isGateFailures(value: unknown): value is NonNullable<OnlineEvalEvent["gateFailures"]> {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isScoreAnalyticsBucket(value: unknown): value is ScoreAnalyticsBucketSnapshot {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const bucket = value as Record<string, unknown>;
  const bucketKeys = Object.keys(bucket);
  return (
    bucketKeys.length === 2 &&
    bucketKeys.includes("totalCases") &&
    bucketKeys.includes("failedCases") &&
    isNonNegativeInteger(bucket.totalCases) &&
    isNonNegativeInteger(bucket.failedCases)
  );
}

/** Categories added after score-analytics/v1 events were first written. */
const INCIDENT_TAXONOMY_ADDED_LATER = ["runtime_failure"] as const;

function isScoreAnalyticsSnapshot(
  value: unknown,
): value is NonNullable<OnlineEvalEvent["scoreAnalytics"]> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const snapshot = value as Record<string, unknown>;
  const snapshotKeys = Object.keys(snapshot);
  const hasExactTopLevelFields =
    snapshotKeys.length === 3 &&
    snapshotKeys.includes("schemaVersion") &&
    snapshotKeys.includes("byIncidentTaxonomy") &&
    snapshotKeys.includes("byControlCategory");
  if (
    !hasExactTopLevelFields ||
    !isSchemaId(snapshot.schemaVersion, "score-analytics/v1") ||
    typeof snapshot.byIncidentTaxonomy !== "object" ||
    snapshot.byIncidentTaxonomy === null ||
    typeof snapshot.byControlCategory !== "object" ||
    snapshot.byControlCategory === null
  ) {
    return false;
  }

  const byIncidentTaxonomy = snapshot.byIncidentTaxonomy as Record<string, unknown>;
  const byControlCategory = snapshot.byControlCategory as Record<string, unknown>;

  /**
   * Events written before a category existed lack its key: read it as zero
   * cases, so older history stays readable. Unknown keys are still refused.
   */
  for (const incidentTaxonomy of INCIDENT_TAXONOMY_ADDED_LATER) {
    if (!(incidentTaxonomy in byIncidentTaxonomy)) {
      byIncidentTaxonomy[incidentTaxonomy] = { totalCases: 0, failedCases: 0 };
    }
  }

  const incidentKeys = Object.keys(byIncidentTaxonomy);
  const controlKeys = Object.keys(byControlCategory);
  if (
    incidentKeys.length !== INCIDENT_TAXONOMY_VALUES.length ||
    controlKeys.length !== CONTROL_CATEGORY_VALUES.length
  ) {
    return false;
  }

  const incidentKeysExact = INCIDENT_TAXONOMY_VALUES.every((incidentTaxonomy) =>
    incidentKeys.includes(incidentTaxonomy),
  );
  const controlKeysExact = CONTROL_CATEGORY_VALUES.every((controlCategory) =>
    controlKeys.includes(controlCategory),
  );
  if (!incidentKeysExact || !controlKeysExact) {
    return false;
  }

  const incidentBucketsValid = INCIDENT_TAXONOMY_VALUES.every((incidentTaxonomy) => {
    const bucket = byIncidentTaxonomy[incidentTaxonomy];
    if (!isScoreAnalyticsBucket(bucket)) {
      return false;
    }
    return bucket.failedCases <= bucket.totalCases;
  });

  const controlBucketsValid = CONTROL_CATEGORY_VALUES.every((controlCategory) => {
    const bucket = byControlCategory[controlCategory];
    if (!isScoreAnalyticsBucket(bucket)) {
      return false;
    }
    return bucket.failedCases <= bucket.totalCases;
  });

  if (!incidentBucketsValid || !controlBucketsValid) {
    return false;
  }

  const incidentTotals = INCIDENT_TAXONOMY_VALUES.reduce(
    (acc, incidentTaxonomy) => {
      const bucket = byIncidentTaxonomy[incidentTaxonomy] as ScoreAnalyticsBucketSnapshot;
      return {
        totalCases: acc.totalCases + bucket.totalCases,
        failedCases: acc.failedCases + bucket.failedCases,
      };
    },
    { totalCases: 0, failedCases: 0 },
  );
  const controlTotals = CONTROL_CATEGORY_VALUES.reduce(
    (acc, controlCategory) => {
      const bucket = byControlCategory[controlCategory] as ScoreAnalyticsBucketSnapshot;
      return {
        totalCases: acc.totalCases + bucket.totalCases,
        failedCases: acc.failedCases + bucket.failedCases,
      };
    },
    { totalCases: 0, failedCases: 0 },
  );

  return (
    incidentTotals.totalCases === controlTotals.totalCases &&
    incidentTotals.failedCases === controlTotals.failedCases
  );
}

export function isOnlineEvalEvent(value: unknown): value is OnlineEvalEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const event = value as Record<string, unknown>;
  const classifierSignals = event.classifierSignals;
  const reviewerCalibrationSignals = event.reviewerCalibrationSignals;
  const scoreAnalytics = event.scoreAnalytics;
  const gateFailures = event.gateFailures;

  if (
    typeof event.timestamp !== "string" ||
    typeof event.gatePassed !== "boolean" ||
    typeof event.passRate !== "number" ||
    typeof event.highRiskFailures !== "number" ||
    !isFamilyPassRates(event.familyPassRates) ||
    (gateFailures !== undefined && !isGateFailures(gateFailures)) ||
    (classifierSignals !== undefined && !isClassifierSignals(classifierSignals)) ||
    (reviewerCalibrationSignals !== undefined &&
      !isReviewerCalibrationSignals(reviewerCalibrationSignals))
  ) {
    return false;
  }

  if (scoreAnalytics !== undefined) {
    if (!isScoreAnalyticsSnapshot(scoreAnalytics)) {
      return false;
    }

    const totals = INCIDENT_TAXONOMY_VALUES.reduce(
      (acc, incidentTaxonomy) => {
        const bucket = scoreAnalytics.byIncidentTaxonomy[incidentTaxonomy];
        return {
          totalCases: acc.totalCases + bucket.totalCases,
          failedCases: acc.failedCases + bucket.failedCases,
        };
      },
      { totalCases: 0, failedCases: 0 },
    );

    if (totals.totalCases === 0) {
      return false;
    }

    const expectedPassRate = (totals.totalCases - totals.failedCases) / totals.totalCases;
    const passRateDelta = Math.abs(expectedPassRate - event.passRate);
    if (passRateDelta > 1e-9) {
      return false;
    }
  }

  return scoreAnalytics === undefined || isScoreAnalyticsSnapshot(scoreAnalytics);
}

export function parseOnlineEventsText(content: string): OnlineEventsReadResult {
  const events: OnlineEvalEvent[] = [];
  let invalidLineCount = 0;

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    try {
      const parsed = JSON.parse(line) as unknown;
      if (!isOnlineEvalEvent(parsed)) {
        invalidLineCount += 1;
        continue;
      }

      events.push(parsed);
    } catch {
      invalidLineCount += 1;
    }
  }

  return { events, invalidLineCount };
}

export async function readOnlineEvents(path: string): Promise<OnlineEventsReadResult> {
  try {
    const content = await readFile(path, "utf8");
    return parseOnlineEventsText(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await mkdir(dirname(path), { recursive: true });
      return { events: [], invalidLineCount: 0 };
    }

    throw error;
  }
}
