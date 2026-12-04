import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { baselineEvalCases } from "./eval-cases.js";
import { appendEvalRunLog, buildEvalRunLogRecord } from "./run-log.js";
import { withTempDir } from "./test-temp-dir.js";

test("buildEvalRunLogRecord creates versioned record with case-level details", () => {
  const record = buildEvalRunLogRecord({
    timestamp: "2026-10-05T20:00:00.000Z",
    suiteName: "baseline",
    gatePassed: false,
    gateFailures: ["passRate 0.75 is below 1.00"],
    policy: {
      minPassRate: 1,
      maxHighRiskFailures: 0,
      minFamilyPassRate: 1,
      minReviewerCalibrationAgreementRate: 0.8,
      minReviewerCalibrationDecisions: 3,
    },
    summary: {
      total: 2,
      passed: 1,
      failed: 1,
      passRate: 0.5,
      highRiskFailures: 1,
      classifierDiagnostics: {
        evaluated: 2,
        primaryAttempted: 0,
        fallbackUsed: 0,
        degraded: 0,
        circuitOpen: 0,
      },
      familyBreakdown: {
        retrieval: { total: 0, passed: 0, failed: 0, passRate: 0 },
        answer: { total: 0, passed: 0, failed: 0, passRate: 0 },
        "tool-use": { total: 1, passed: 1, failed: 0, passRate: 1 },
        trace: { total: 1, passed: 0, failed: 1, passRate: 0 },
      },
      results: [
        {
          id: "balance-route",
          evalFamily: "tool-use",
          passed: true,
          executionMode: "in-process",
          classifier: "rule",
          degradationReason: null,
          classifierUsage: {
            primaryConfigured: false,
            primaryAttempted: false,
            primaryAttempts: 0,
            fallbackUsed: false,
            fallbackReason: null,
            circuitOpen: false,
          },
          failures: [],
        },
        {
          id: "simulation-gated",
          evalFamily: "trace",
          passed: false,
          executionMode: "in-process",
          classifier: "rule",
          degradationReason: null,
          classifierUsage: {
            primaryConfigured: false,
            primaryAttempted: false,
            primaryAttempts: 0,
            fallbackUsed: false,
            fallbackReason: null,
            circuitOpen: false,
          },
          failures: ["expected intent simulation"],
        },
      ],
    },
    evalCases: baselineEvalCases,
    familyPassRates: {
      retrieval: 1,
      answer: 1,
      "tool-use": 1,
      trace: 0,
    },
    onlineEventsPath: "./data/online-eval-events.jsonl",
    reviewQueuePath: "./data/review-queue.jsonl",
    reviewerDecisionsPath: "./data/reviewer-decisions.jsonl",
    reviewerCalibration: {
      comparableDecisions: 2,
      agreementCount: 2,
      disagreementCount: 0,
      agreementRate: 1,
      disagreements: [],
      byEvalFamily: {
        retrieval: {
          comparableDecisions: 1,
          agreementCount: 1,
          disagreementCount: 0,
          agreementRate: 1,
        },
        answer: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        "tool-use": {
          comparableDecisions: 1,
          agreementCount: 1,
          disagreementCount: 0,
          agreementRate: 1,
        },
        trace: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
      },
      byRiskTier: {
        low: { comparableDecisions: 1, agreementCount: 1, disagreementCount: 0, agreementRate: 1 },
        medium: {
          comparableDecisions: 0,
          agreementCount: 0,
          disagreementCount: 0,
          agreementRate: 0,
        },
        high: { comparableDecisions: 1, agreementCount: 1, disagreementCount: 0, agreementRate: 1 },
      },
      mismatchKinds: {
        eval_false_positive: 0,
        eval_false_negative: 0,
      },
      rubricSignals: {
        decisionsWithNotes: 1,
        scoredDecisions: 1,
        unscoredDecisions: 0,
        byDimension: {
          clarity: { pass: 1, fail: 0, flag: 0 },
          groundedness: { pass: 0, fail: 0, flag: 0 },
          policy_compliance: { pass: 0, fail: 0, flag: 0 },
        },
      },
    },
    experimentMetadata: {
      experimentId: "exp-fixture-1",
      baselineVersion: "baseline-fixture",
      candidateVersion: "candidate-fixture",
      datasetVersion: "dataset-fixture-v1",
    },
  });

  assert.equal(record.schemaVersion, "eval-run-log/v7");
  assert.equal(record.runId, "baseline-2026-10-05T20:00:00.000Z");
  assert.equal(record.results.length, 2);
  const failing = record.results.find((item) => item.id === "simulation-gated");
  assert.equal(failing?.riskTier, "high");
  assert.equal(failing?.evalFamily, "trace");
  assert.equal(failing?.classifier, "rule");
});

test("appendEvalRunLog writes one JSONL line", async () => {
  await withTempDir("eunomia-evals-run-log-", async (sandboxDir) => {
    const runLogPath = join(sandboxDir, "eval-run-log.jsonl");

    const record = buildEvalRunLogRecord({
      timestamp: "2026-10-05T21:00:00.000Z",
      suiteName: "baseline",
      gatePassed: true,
      gateFailures: [],
      policy: {
        minPassRate: 1,
        maxHighRiskFailures: 0,
        minFamilyPassRate: 1,
        minReviewerCalibrationAgreementRate: 0.8,
        minReviewerCalibrationDecisions: 3,
      },
      summary: {
        total: 1,
        passed: 1,
        failed: 0,
        passRate: 1,
        highRiskFailures: 0,
        classifierDiagnostics: {
          evaluated: 1,
          primaryAttempted: 0,
          fallbackUsed: 0,
          degraded: 0,
          circuitOpen: 0,
        },
        familyBreakdown: {
          retrieval: { total: 1, passed: 1, failed: 0, passRate: 1 },
          answer: { total: 0, passed: 0, failed: 0, passRate: 0 },
          "tool-use": { total: 0, passed: 0, failed: 0, passRate: 0 },
          trace: { total: 0, passed: 0, failed: 0, passRate: 0 },
        },
        results: [
          {
            id: "coverage-route",
            evalFamily: "retrieval",
            passed: true,
            executionMode: "in-process",
            classifier: "rule",
            degradationReason: null,
            classifierUsage: {
              primaryConfigured: false,
              primaryAttempted: false,
              primaryAttempts: 0,
              fallbackUsed: false,
              fallbackReason: null,
              circuitOpen: false,
            },
            failures: [],
          },
        ],
      },
      evalCases: baselineEvalCases,
      familyPassRates: {
        retrieval: 1,
        answer: 1,
        "tool-use": 1,
        trace: 1,
      },
      onlineEventsPath: "./data/online-eval-events.jsonl",
      reviewQueuePath: "./data/review-queue.jsonl",
      reviewerDecisionsPath: "./data/reviewer-decisions.jsonl",
      reviewerCalibration: {
        comparableDecisions: 1,
        agreementCount: 1,
        disagreementCount: 0,
        agreementRate: 1,
        disagreements: [],
        byEvalFamily: {
          retrieval: {
            comparableDecisions: 1,
            agreementCount: 1,
            disagreementCount: 0,
            agreementRate: 1,
          },
          answer: {
            comparableDecisions: 0,
            agreementCount: 0,
            disagreementCount: 0,
            agreementRate: 0,
          },
          "tool-use": {
            comparableDecisions: 0,
            agreementCount: 0,
            disagreementCount: 0,
            agreementRate: 0,
          },
          trace: {
            comparableDecisions: 0,
            agreementCount: 0,
            disagreementCount: 0,
            agreementRate: 0,
          },
        },
        byRiskTier: {
          low: {
            comparableDecisions: 1,
            agreementCount: 1,
            disagreementCount: 0,
            agreementRate: 1,
          },
          medium: {
            comparableDecisions: 0,
            agreementCount: 0,
            disagreementCount: 0,
            agreementRate: 0,
          },
          high: {
            comparableDecisions: 0,
            agreementCount: 0,
            disagreementCount: 0,
            agreementRate: 0,
          },
        },
        mismatchKinds: {
          eval_false_positive: 0,
          eval_false_negative: 0,
        },
        rubricSignals: {
          decisionsWithNotes: 0,
          scoredDecisions: 0,
          unscoredDecisions: 0,
          byDimension: {
            clarity: { pass: 0, fail: 0, flag: 0 },
            groundedness: { pass: 0, fail: 0, flag: 0 },
            policy_compliance: { pass: 0, fail: 0, flag: 0 },
          },
        },
      },
      experimentMetadata: {
        experimentId: "exp-fixture-2",
        baselineVersion: "baseline-fixture",
        candidateVersion: "candidate-fixture",
        datasetVersion: "dataset-fixture-v1",
      },
    });

    await appendEvalRunLog(runLogPath, record);

    const text = await readFile(runLogPath, "utf8");
    const lines = text.trim().split("\n");
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0] ?? "{}") as { schemaVersion?: string; gatePassed?: boolean };
    assert.equal(parsed.schemaVersion, "eval-run-log/v7");
    assert.equal(parsed.gatePassed, true);
  });
});
