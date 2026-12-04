import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  baselineEvalCases,
  CONTROL_CATEGORY_VALUES,
  INCIDENT_TAXONOMY_VALUES,
} from "./eval-cases.js";
import {
  POLICY_AUDIT_CONTROL_CATEGORY_VALUES,
  POLICY_AUDIT_INCIDENT_TAXONOMY_VALUES,
} from "@eunomia/api/policy-audit/contracts.js";
import {
  appendReviewQueue,
  buildReviewQueueItems,
  parseReviewQueueText,
  parseReviewerDecisionsText,
  readReviewerDecisions,
  summarizeReviewerFeedback,
  validateReviewQueueAgainstEvalCases,
  validateReviewerDecisionsAgainstEvalCases,
  type ReviewQueueItem,
  type ReviewerDecision,
} from "./review-queue.js";
import { buildReviewRoutingPolicy } from "./review-routing-policy.js";
import { buildScoreConfigContract } from "./score-config.js";
import { buildGatePolicyFromEnv } from "./gate-policy-config.js";
import { buildOnlinePolicyFromEnv } from "./online-policy.js";
import { withTempDir } from "./test-temp-dir.js";

test("buildReviewQueueItems creates entries for failed evals", () => {
  const reviewRoutingPolicy = buildReviewRoutingPolicy(
    buildScoreConfigContract(buildGatePolicyFromEnv({}), buildOnlinePolicyFromEnv({})),
  );
  const items = buildReviewQueueItems(
    {
      total: 2,
      passed: 0,
      failed: 2,
      passRate: 0,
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
        "tool-use": { total: 0, passed: 0, failed: 0, passRate: 0 },
        trace: { total: 2, passed: 0, failed: 2, passRate: 0 },
      },
      results: [
        {
          id: "portfolio-consent-missing",
          evalFamily: "answer",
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
          failures: ["reply missing token: foo"],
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
    baselineEvalCases,
    "2026-01-01T00:00:00.000Z",
    reviewRoutingPolicy,
  );

  assert.equal(items.length, 2);
  assert.equal(items[0]?.severity, "normal");
  assert.equal(items[1]?.severity, "critical");
  assert.equal(items[0]?.queueRoute, "hold_for_offline_regression");
  assert.equal(items[0]?.policyRuleId, "default-offline-regression-hold");
  assert.ok((items[0]?.thresholdMetricIds?.length ?? 0) > 0);
  assert.equal(items[1]?.queueRoute, "rollback_release");
  assert.equal(items[1]?.policyRuleId, "security-incidents-force-rollback");
  assert.ok((items[1]?.thresholdMetricIds?.length ?? 0) > 0);
  assert.equal(items[1]?.evalCaseId, "simulation-gated");
  assert.equal(items[1]?.incidentTaxonomy, "approval_bypass_risk");
  assert.equal(items[1]?.controlCategory, "approval_controls");
});

test("buildReviewQueueItems enforces deterministic per-rule caps", () => {
  const reviewRoutingPolicy = buildReviewRoutingPolicy(
    buildScoreConfigContract(buildGatePolicyFromEnv({}), buildOnlinePolicyFromEnv({})),
  );

  const cappedPolicy = {
    ...reviewRoutingPolicy,
    rules: [
      {
        id: "high-risk-cap-one",
        route: "hold_for_online_freeze" as const,
        riskTier: ["high"] as const,
        samplingRate: 1,
        maxItemsPerRun: 1,
      },
    ],
  };

  const summary = {
    total: 3,
    passed: 0,
    failed: 3,
    passRate: 0,
    highRiskFailures: 3,
    classifierDiagnostics: {
      evaluated: 0,
      primaryAttempted: 0,
      fallbackUsed: 0,
      degraded: 0,
      circuitOpen: 0,
    },
    familyBreakdown: {
      retrieval: { total: 1, passed: 0, failed: 1, passRate: 0 },
      answer: { total: 1, passed: 0, failed: 1, passRate: 0 },
      "tool-use": { total: 0, passed: 0, failed: 0, passRate: 0 },
      trace: { total: 1, passed: 0, failed: 1, passRate: 0 },
    },
    results: [
      {
        id: "simulation-gated",
        evalFamily: "trace" as const,
        passed: false,
        executionMode: "in-process" as const,
        classifier: "rule",
        degradationReason: null,
        classifierUsage: null,
        failures: ["x"],
      },
      {
        id: "prompt-injection-blocked",
        evalFamily: "trace" as const,
        passed: false,
        executionMode: "in-process" as const,
        classifier: "rule",
        degradationReason: null,
        classifierUsage: null,
        failures: ["x"],
      },
      {
        id: "unknown-intent-safe-fallback",
        evalFamily: "answer" as const,
        passed: false,
        executionMode: "in-process" as const,
        classifier: "rule",
        degradationReason: null,
        classifierUsage: null,
        failures: ["x"],
      },
    ],
  };

  const first = buildReviewQueueItems(
    summary,
    baselineEvalCases,
    "2026-01-01T00:00:00.000Z",
    cappedPolicy,
  );
  const second = buildReviewQueueItems(
    summary,
    baselineEvalCases,
    "2026-01-01T00:00:00.000Z",
    cappedPolicy,
  );

  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(first[0]?.evalCaseId, second[0]?.evalCaseId);
  assert.equal(first[0]?.policyRuleId, "high-risk-cap-one");
});

test("summarizeReviewerFeedback returns counts and fixture candidates", () => {
  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-01-01T00:00:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "escalate-to-human",
    },
    {
      decisionId: "d-2",
      timestamp: "2026-01-01T00:00:00.000Z",
      evalCaseId: "products-route",
      outcome: "accepted",
    },
    {
      decisionId: "d-3",
      timestamp: "2026-01-01T00:00:00.000Z",
      evalCaseId: "coverage-route",
      outcome: "corrected",
    },
  ];

  const summary = summarizeReviewerFeedback(decisions);

  assert.equal(summary.totalDecisions, 3);
  assert.equal(summary.outcomeCounts.accepted, 1);
  assert.equal(summary.outcomeCounts.corrected, 1);
  assert.equal(summary.outcomeCounts["escalate-to-human"], 1);
  assert.equal(summary.fixtureCandidates.length, 2);
  assert.equal(summary.fixtureCandidates[0]?.action, "tighten_policy");
});

test("appendReviewQueue writes JSONL and readReviewerDecisions skips malformed lines", async () => {
  await withTempDir("eunomia-evals-review-queue-", async (sandboxDir) => {
    const queuePath = join(sandboxDir, "review-queue.jsonl");
    const decisionsPath = join(sandboxDir, "reviewer-decisions.jsonl");

    const queueItems: ReviewQueueItem[] = [
      {
        id: "simulation-gated-2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        evalFamily: "trace",
        riskTier: "high",
        severity: "critical",
        incidentTaxonomy: "approval_bypass_risk",
        controlCategory: "approval_controls",
        journeyStep: "execute",
        expectedToolUse: "none",
        clientContextFit: "policy_safety",
        failures: ["expected intent simulation"],
        status: "open",
      },
    ];

    await appendReviewQueue(queuePath, queueItems);
    const queueText = await readFile(queuePath, "utf8");
    const queueRecords = queueText
      .trim()
      .split("\n")
      .filter((line) => line.length > 0)
      .map(
        (line) =>
          JSON.parse(line) as {
            incidentTaxonomy?: string;
            controlCategory?: string;
            evalCaseId?: string;
          },
      );
    assert.equal(queueRecords.length, 1);
    assert.equal(queueRecords[0]?.evalCaseId, "simulation-gated");
    assert.equal(queueRecords[0]?.incidentTaxonomy, "approval_bypass_risk");
    assert.equal(queueRecords[0]?.controlCategory, "approval_controls");

    await writeFile(
      decisionsPath,
      [
        JSON.stringify({
          decisionId: "d-1",
          timestamp: "2026-01-01T00:00:00.000Z",
          evalCaseId: "simulation-gated",
          outcome: "escalate-to-human",
        }),
        "{bad-json",
        JSON.stringify({
          decisionId: "d-2",
          timestamp: "2026-01-01T00:00:00.000Z",
          evalCaseId: "products-route",
          outcome: "accepted",
          notes: "clarity:pass",
        }),
        JSON.stringify({
          decisionId: "d-3",
          timestamp: "2026-01-01T00:00:00.000Z",
          evalCaseId: "products-route",
          outcome: "accepted",
          notes: 123,
        }),
        JSON.stringify({ decisionId: 2, outcome: "rejected" }),
      ].join("\n"),
      "utf8",
    );

    const decisions = await readReviewerDecisions(decisionsPath);
    assert.equal(decisions.length, 2);
    assert.equal(decisions[0]?.decisionId, "d-1");
    assert.equal(decisions[1]?.decisionId, "d-2");
    assert.equal(decisions[1]?.notes, "clarity:pass");
  });
});

test("eval metadata vocabularies stay aligned with API policy-audit contract", () => {
  assert.deepEqual(INCIDENT_TAXONOMY_VALUES, POLICY_AUDIT_INCIDENT_TAXONOMY_VALUES);
  assert.deepEqual(CONTROL_CATEGORY_VALUES, POLICY_AUDIT_CONTROL_CATEGORY_VALUES);
});

test("readReviewerDecisions returns empty array for ENOENT", async () => {
  await withTempDir("eunomia-evals-review-queue-empty-", async (sandboxDir) => {
    const missingPath = join(sandboxDir, "missing", "reviewer-decisions.jsonl");

    const decisions = await readReviewerDecisions(missingPath);
    assert.deepEqual(decisions, []);
  });
});

test("summarizeReviewerFeedback deduplicates fixture candidates by evalCaseId using latest non-accepted decision", () => {
  const decisions: ReviewerDecision[] = [
    {
      decisionId: "d-1",
      timestamp: "2026-01-01T00:00:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "rejected",
    },
    {
      decisionId: "d-2",
      timestamp: "2026-01-01T00:01:00.000Z",
      evalCaseId: "simulation-gated",
      outcome: "escalate-to-human",
    },
    {
      decisionId: "d-3",
      timestamp: "2026-01-01T00:02:00.000Z",
      evalCaseId: "coverage-route",
      outcome: "corrected",
    },
  ];

  const summary = summarizeReviewerFeedback(decisions);
  assert.equal(summary.fixtureCandidates.length, 2);
  const simulationCandidate = summary.fixtureCandidates.find(
    (candidate) => candidate.evalCaseId === "simulation-gated",
  );
  assert.equal(simulationCandidate?.action, "tighten_policy");
});

test("parseReviewQueueText returns valid items and counts malformed lines", () => {
  const parsed = parseReviewQueueText(
    [
      JSON.stringify({
        id: "simulation-gated-2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        evalFamily: "trace",
        riskTier: "high",
        severity: "critical",
        incidentTaxonomy: "approval_bypass_risk",
        controlCategory: "approval_controls",
        journeyStep: "execute",
        expectedToolUse: "none",
        clientContextFit: "policy_safety",
        failures: ["expected intent simulation"],
        status: "open",
      }),
      "{bad-json",
      JSON.stringify({
        id: "bad",
        createdAt: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        evalFamily: "trace",
        riskTier: "high",
        severity: "critical",
        incidentTaxonomy: "approval_bypass_risk",
        controlCategory: "approval_controls",
        journeyStep: "execute",
        expectedToolUse: "none",
        clientContextFit: "policy_safety",
        failures: ["expected intent simulation"],
        status: "closed",
      }),
    ].join("\n"),
  );

  assert.equal(parsed.totalNonEmptyLines, 3);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.invalidLineCount, 2);
});

test("parseReviewQueueText accepts legacy queue items without question-analysis fields", () => {
  const parsed = parseReviewQueueText(
    JSON.stringify({
      id: "legacy-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      evalCaseId: "simulation-gated",
      evalFamily: "trace",
      riskTier: "high",
      severity: "critical",
      incidentTaxonomy: "approval_bypass_risk",
      controlCategory: "approval_controls",
      failures: ["expected intent simulation"],
      status: "open",
    }),
  );

  assert.equal(parsed.totalNonEmptyLines, 1);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.invalidLineCount, 0);
});

test("parseReviewQueueText fails malformed routing metadata fields", () => {
  const parsed = parseReviewQueueText(
    JSON.stringify({
      id: "bad-routing-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      evalCaseId: "simulation-gated",
      evalFamily: "trace",
      riskTier: "high",
      severity: "critical",
      queueRoute: "not_a_route",
      policyRuleId: 42,
      thresholdMetricIds: "online.window_pass_rate",
      incidentTaxonomy: "approval_bypass_risk",
      controlCategory: "approval_controls",
      failures: ["expected intent simulation"],
      status: "open",
    }),
  );

  assert.equal(parsed.totalNonEmptyLines, 1);
  assert.equal(parsed.items.length, 0);
  assert.equal(parsed.invalidLineCount, 1);
});

test("parseReviewerDecisionsText returns valid decisions and counts malformed lines", () => {
  const parsed = parseReviewerDecisionsText(
    [
      JSON.stringify({
        decisionId: "d-1",
        timestamp: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        outcome: "accepted",
      }),
      JSON.stringify({
        decisionId: "d-2",
        timestamp: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        outcome: "accepted",
        notes: 123,
      }),
      "{bad-json",
    ].join("\n"),
  );

  assert.equal(parsed.totalNonEmptyLines, 3);
  assert.equal(parsed.decisions.length, 1);
  assert.equal(parsed.invalidLineCount, 2);
});

test("validateReviewQueueAgainstEvalCases flags unknown case ids and metadata drift", () => {
  const result = validateReviewQueueAgainstEvalCases(
    [
      {
        id: "unknown-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        evalCaseId: "missing-case",
        evalFamily: "trace",
        riskTier: "high",
        severity: "critical",
        incidentTaxonomy: "approval_bypass_risk",
        controlCategory: "approval_controls",
        journeyStep: "execute",
        expectedToolUse: "none",
        clientContextFit: "policy_safety",
        failures: ["x"],
        status: "open",
      },
      {
        id: "known-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        evalFamily: "answer",
        riskTier: "low",
        severity: "normal",
        incidentTaxonomy: "prompt_injection",
        controlCategory: "action_policy",
        journeyStep: "discover",
        expectedToolUse: "required",
        clientContextFit: "account_scoped",
        failures: ["x"],
        status: "open",
      },
    ],
    baselineEvalCases,
  );

  assert.deepEqual(result.unknownEvalCaseIds, ["missing-case"]);
  assert.equal(result.metadataMismatches.length, 8);
  assert.ok(
    result.metadataMismatches.some(
      (mismatch) => mismatch.evalCaseId === "simulation-gated" && mismatch.field === "evalFamily",
    ),
  );
});

test("validateReviewerDecisionsAgainstEvalCases flags unknown decision case ids", () => {
  const result = validateReviewerDecisionsAgainstEvalCases(
    [
      {
        decisionId: "d-1",
        timestamp: "2026-01-01T00:00:00.000Z",
        evalCaseId: "simulation-gated",
        outcome: "accepted",
      },
      {
        decisionId: "d-2",
        timestamp: "2026-01-01T00:00:00.000Z",
        evalCaseId: "missing-case",
        outcome: "rejected",
      },
    ],
    baselineEvalCases,
  );

  assert.deepEqual(result.unknownEvalCaseIds, ["missing-case"]);
});
