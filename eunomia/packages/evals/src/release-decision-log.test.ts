import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { appendReleaseDecisionLog, buildReleaseDecisionLogRecord } from "./release-decision-log.js";
import { withTempDir } from "./test-temp-dir.js";

test("buildReleaseDecisionLogRecord stores deterministic gate decision evidence", () => {
  const record = buildReleaseDecisionLogRecord({
    timestamp: "2026-10-08T19:00:00.000Z",
    gateStatus: {
      gatePassed: false,
      checkStatuses: {
        preflight: true,
        offline: true,
        reviewQueueRouting: true,
        online: false,
        onlineEventsHygiene: true,
      },
      failedChecks: ["online"],
    },
    releaseDecision: {
      action: "rollback_release",
      reason: "online monitor recommended rollback",
      blockingChecks: ["online"],
      severity: "critical",
      recommendedCommand: "pnpm eval:online",
      autoBlockRelease: true,
      onlineReasons: ["windowHighRiskFailures 2 exceeds 0"],
      topGateFailures: [{ failure: "maxHighRiskFailures", count: 2 }],
      policyAuditReasons: [],
      policyAuditBreach: false,
    },
    experimentMetadata: {
      experimentId: "exp-release-1",
      baselineVersion: "baseline-fixture",
      candidateVersion: "candidate-fixture",
      datasetVersion: "dataset-fixture-v1",
    },
  });

  assert.deepEqual(record, {
    schemaVersion: "release-decision-log/v2",
    timestamp: "2026-10-08T19:00:00.000Z",
    gatePassed: false,
    failedChecks: ["online"],
    experimentMetadata: {
      experimentId: "exp-release-1",
      baselineVersion: "baseline-fixture",
      candidateVersion: "candidate-fixture",
      datasetVersion: "dataset-fixture-v1",
    },
    releaseDecision: {
      action: "rollback_release",
      reason: "online monitor recommended rollback",
      blockingChecks: ["online"],
      severity: "critical",
      recommendedCommand: "pnpm eval:online",
      autoBlockRelease: true,
      onlineReasons: ["windowHighRiskFailures 2 exceeds 0"],
      topGateFailures: [{ failure: "maxHighRiskFailures", count: 2 }],
      policyAuditReasons: [],
      policyAuditBreach: false,
    },
  });
});

test("appendReleaseDecisionLog writes JSONL decision records", async () => {
  await withTempDir("release-decision-log-", async (dir) => {
    const logPath = join(dir, "release-decisions.jsonl");
    const record = buildReleaseDecisionLogRecord({
      timestamp: "2026-10-08T19:01:00.000Z",
      gateStatus: {
        gatePassed: true,
        checkStatuses: {
          preflight: true,
          offline: true,
          reviewQueueRouting: true,
          online: true,
          onlineEventsHygiene: true,
        },
        failedChecks: [],
      },
      releaseDecision: {
        action: "proceed",
        reason: "all gate checks passed",
        blockingChecks: [],
        severity: "info",
        recommendedCommand: "pnpm eval:gate",
        autoBlockRelease: false,
        onlineReasons: [],
        topGateFailures: [],
        policyAuditReasons: [],
        policyAuditBreach: false,
      },
      experimentMetadata: null,
    });

    await appendReleaseDecisionLog(logPath, record);

    const content = await readFile(logPath, "utf8");
    const lines = content.trim().split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), record);
  });
});
