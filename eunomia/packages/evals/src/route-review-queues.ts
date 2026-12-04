import { readFile } from "node:fs/promises";
import { baselineEvalCases } from "./eval-cases.js";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";
import { buildGatePolicyFromEnv } from "./gate-policy-config.js";
import { buildOnlinePolicyFromEnv } from "./online-policy.js";
import {
  appendReviewQueue,
  buildReviewQueueItems,
  parseReviewQueueText,
  type ReviewQueueItem,
} from "./review-queue.js";
import { buildReviewRoutingPolicy } from "./review-routing-policy.js";
import { buildScoreConfigContract } from "./score-config.js";
import type { EvalSummary } from "./suite.js";
import { writeEvalCliJson } from "./cli-runtime.js";

interface QueueRoutingRecordResult {
  id: string;
  passed: boolean;
  failures: string[];
}

interface QueueRoutingRecord {
  schemaVersion: string;
  runId: string;
  timestamp: string;
  results: QueueRoutingRecordResult[];
}

function isQueueRoutingRecordResult(value: unknown): value is QueueRoutingRecordResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    id?: unknown;
    passed?: unknown;
    failures?: unknown;
  };

  return (
    typeof candidate.id === "string" &&
    typeof candidate.passed === "boolean" &&
    Array.isArray(candidate.failures) &&
    candidate.failures.every((item) => typeof item === "string")
  );
}

function isQueueRoutingRecord(value: unknown): value is QueueRoutingRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    schemaVersion?: unknown;
    runId?: unknown;
    timestamp?: unknown;
    results?: unknown;
  };

  return (
    typeof candidate.schemaVersion === "string" &&
    typeof candidate.runId === "string" &&
    typeof candidate.timestamp === "string" &&
    Array.isArray(candidate.results) &&
    candidate.results.every((item) => isQueueRoutingRecordResult(item))
  );
}

export function parseLatestRunLogRecord(content: string): QueueRoutingRecord {
  const nonEmptyLines = content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (nonEmptyLines.length === 0) {
    throw new Error("[eunomia-evals] run log was empty; cannot route review queue");
  }

  const latestLine = nonEmptyLines[nonEmptyLines.length - 1] ?? "";
  const parsed = JSON.parse(latestLine) as unknown;
  if (!isQueueRoutingRecord(parsed)) {
    throw new Error("[eunomia-evals] latest run log record had unexpected shape");
  }
  return parsed;
}

async function readExistingReviewQueueIds(path: string): Promise<Set<string>> {
  try {
    const content = await readFile(path, "utf8");
    const parsed = parseReviewQueueText(content);
    return new Set(parsed.items.map((item) => item.id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new Set();
    }
    throw error;
  }
}

export function filterNewReviewQueueItems(
  items: ReviewQueueItem[],
  existingIds: ReadonlySet<string>,
): { newItems: ReviewQueueItem[]; skippedItems: number } {
  const newItems = items.filter((item) => !existingIds.has(item.id));
  return {
    newItems,
    skippedItems: items.length - newItems.length,
  };
}

function buildSummaryForQueueRouting(runRecord: QueueRoutingRecord): EvalSummary {
  const evalCaseById = new Map(baselineEvalCases.map((evalCase) => [evalCase.id, evalCase]));
  const results = runRecord.results.map((result) => ({
    id: result.id,
    evalFamily: evalCaseById.get(result.id)?.evalFamily ?? "trace",
    riskTier: evalCaseById.get(result.id)?.riskTier,
    passed: result.passed,
    executionMode: "in-process" as const,
    classifier: null,
    degradationReason: null,
    classifierUsage: null,
    failures: result.failures,
  }));

  const total = results.length;
  const passed = results.filter((result) => result.passed).length;
  const failed = total - passed;

  return {
    total,
    passed,
    failed,
    passRate: total === 0 ? 0 : passed / total,
    highRiskFailures: 0,
    classifierDiagnostics: {
      evaluated: 0,
      primaryAttempted: 0,
      fallbackUsed: 0,
      degraded: 0,
      circuitOpen: 0,
    },
    familyBreakdown: {
      retrieval: { total: 0, passed: 0, failed: 0, passRate: 0 },
      answer: { total: 0, passed: 0, failed: 0, passRate: 0 },
      "tool-use": { total: 0, passed: 0, failed: 0, passRate: 0 },
      trace: { total: 0, passed: 0, failed: 0, passRate: 0 },
    },
    results,
  };
}

export async function routeReviewQueuesMain(): Promise<void> {
  const runConfig = buildEvalRunConfigFromEnv(process.env);
  if (runConfig.warnings.length > 0) {
    console.warn(
      `[eunomia-evals] ${runConfig.warnings.length} eval run env override(s) were invalid or deprecated and fallback values were used`,
    );
  }

  const runLogContent = await readFile(runConfig.runLogPath, "utf8");
  const latestRunRecord = parseLatestRunLogRecord(runLogContent);

  const gatePolicy = buildGatePolicyFromEnv(process.env);
  const onlinePolicy = buildOnlinePolicyFromEnv(process.env);
  const scoreConfig = buildScoreConfigContract(gatePolicy, onlinePolicy);
  const reviewRoutingPolicy = buildReviewRoutingPolicy(scoreConfig);

  const summary = buildSummaryForQueueRouting(latestRunRecord);
  const reviewItems = buildReviewQueueItems(
    summary,
    baselineEvalCases,
    latestRunRecord.timestamp,
    reviewRoutingPolicy,
  );
  const existingReviewQueueIds = await readExistingReviewQueueIds(runConfig.reviewQueuePath);
  const { newItems, skippedItems } = filterNewReviewQueueItems(reviewItems, existingReviewQueueIds);
  await appendReviewQueue(runConfig.reviewQueuePath, newItems);

  writeEvalCliJson({
    runLogPath: runConfig.runLogPath,
    reviewQueuePath: runConfig.reviewQueuePath,
    sourceRunId: latestRunRecord.runId,
    sourceSchemaVersion: latestRunRecord.schemaVersion,
    createdItems: newItems.length,
    skippedExistingItems: skippedItems,
    runConfigWarnings: runConfig.warnings,
  });
}
