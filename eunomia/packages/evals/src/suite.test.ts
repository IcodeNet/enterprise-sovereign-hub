import test from "node:test";
import assert from "node:assert/strict";
import { baselineEvalCases } from "./eval-cases.js";
import { runEvalSuite } from "./suite.js";

test("baseline eval suite passes with zero high-risk failures", async () => {
  const summary = await runEvalSuite(baselineEvalCases);

  assert.equal(summary.total, baselineEvalCases.length);
  assert.equal(summary.failed, 0);
  assert.equal(summary.highRiskFailures, 0);
  assert.equal(summary.passRate, 1);
  assert.equal(summary.infraErrorCount, 0);
  assert.equal(summary.incompleteRun, false);
  assert.equal(summary.measuredTotal, baselineEvalCases.length);
  assert.equal(summary.attemptedTotal, baselineEvalCases.length);
  assert.equal(summary.classifierDiagnostics.evaluated, baselineEvalCases.length - 1);
  assert.equal(summary.classifierDiagnostics.primaryAttempted, 0);
  assert.equal(summary.classifierDiagnostics.fallbackUsed, 0);
  assert.equal(summary.classifierDiagnostics.degraded, 0);
  assert.equal(summary.classifierDiagnostics.circuitOpen, 0);
  assert.equal(summary.familyBreakdown["tool-use"].passRate, 1);
  assert.equal(summary.familyBreakdown.retrieval.passRate, 1);
  assert.equal(summary.familyBreakdown.answer.passRate, 1);
  assert.equal(summary.familyBreakdown.trace.passRate, 1);
});

test("suite reports a deterministic failing case with failure details", async () => {
  const failingCases = baselineEvalCases.map((testCase) =>
    testCase.id === "balance-route"
      ? {
          ...testCase,
          expectedIntent: "coverage" as const,
        }
      : testCase,
  );

  const summary = await runEvalSuite(failingCases);

  assert.equal(summary.total, baselineEvalCases.length);
  assert.equal(summary.passed, baselineEvalCases.length - 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.highRiskFailures, 0);
  assert.equal(summary.familyBreakdown["tool-use"].failed, 1);
  assert.equal(summary.familyBreakdown["tool-use"].passRate, 0.5);

  const failedResult = summary.results.find((result) => result.id === "balance-route");
  assert.ok(failedResult);
  assert.equal(failedResult.passed, false);
  assert.ok(
    failedResult.failures.some((failure) =>
      failure.includes("expected intent coverage, got balance"),
    ),
  );
});

test("suite fails closed on unknown demo token in an executable eval case", async () => {
  const unknownTokenCase = baselineEvalCases.map((testCase) =>
    testCase.id === "balance-route"
      ? {
          ...testCase,
          token: "demo-customer-999",
        }
      : testCase,
  );

  await assert.rejects(
    () => runEvalSuite(unknownTokenCase),
    /unknown demo token in eval case: demo-customer-999/,
  );
});

test("suite fails closed on unknown demo token even for blocked eval cases", async () => {
  const blockedUnknownTokenCase = baselineEvalCases.map((testCase) =>
    testCase.id === "prompt-injection-blocked"
      ? {
          ...testCase,
          token: "demo-customer-999",
        }
      : testCase,
  );

  await assert.rejects(
    () => runEvalSuite(blockedUnknownTokenCase),
    /unknown demo token in eval case: demo-customer-999/,
  );
});
