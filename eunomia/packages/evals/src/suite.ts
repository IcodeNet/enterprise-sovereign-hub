import type { ClassifierProviderUsage } from "@eunomia/api/agent/intent-classifier.js";
import { withRuleClassifier } from "./classifier-env-override.js";
import { assertEvalCaseTokensKnown } from "./eval-demo-token.js";
import { chatTurn, withApp } from "./turn-harness.js";
import type { EvalCase } from "./eval-cases.js";
import { EVAL_FAMILY_VALUES, type EvalFamily } from "./eval-cases.js";

export interface EvalFamilySummary {
  total: number;
  passed: number;
  failed: number;
  passRate: number;
}

export interface EvalResult {
  id: string;
  evalFamily: EvalFamily;
  riskTier?: "low" | "medium" | "high";
  passed: boolean;
  outcome?: "pass" | "eval_failure" | "infra_error";
  executionMode: "in-process";
  classifier: string | null;
  degradationReason: string | null;
  classifierUsage: {
    primaryConfigured: boolean;
    primaryAttempted: boolean;
    primaryAttempts: number;
    fallbackUsed: boolean;
    fallbackReason: string | null;
    circuitOpen: boolean;
  } | null;
  scoreEvidence?: {
    intentScore: number;
    toolScore: number;
    replyCoverageScore: number;
    deterministicClassifierScore: number;
  };
  failures: string[];
}

export interface ClassifierDiagnosticsSummary {
  evaluated: number;
  primaryAttempted: number;
  fallbackUsed: number;
  degraded: number;
  circuitOpen: number;
}

export interface EvalSummary {
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  attemptedTotal?: number;
  measuredTotal?: number;
  infraErrorCount?: number;
  incompleteRun?: boolean;
  highRiskFailures: number;
  classifierDiagnostics: ClassifierDiagnosticsSummary;
  familyBreakdown: Record<EvalFamily, EvalFamilySummary>;
  results: EvalResult[];
}

function emptyFamilyBreakdown(): Record<EvalFamily, EvalFamilySummary> {
  return Object.fromEntries(
    EVAL_FAMILY_VALUES.map((family) => [family, { total: 0, passed: 0, failed: 0, passRate: 0 }]),
  ) as Record<EvalFamily, EvalFamilySummary>;
}

export async function runEvalSuite(cases: EvalCase[]): Promise<EvalSummary> {
  assertEvalCaseTokensKnown(cases);
  const results: EvalResult[] = [];
  await withRuleClassifier(async () => {
    for (const testCase of cases) {
      const failures: string[] = [];
      try {
        /**
         * One harness (roadmap 5): the case is a real chat turn through the
         * whole pipeline, as a customer would send it, not a call to the
         * agent alone. Each case gets a fresh app, so none affects another.
         */
        const { body } = await withApp({}, (app) =>
          chatTurn<{
            intent: string;
            toolCalled: string | null;
            reply: string;
            toolResult: { rows: unknown[] } | null;
            classifier: string | null;
            degradationReason: string | null;
            classifierUsage: ClassifierProviderUsage | null;
          }>(app, testCase.token, { message: testCase.message }),
        );
        const classification = body.classifierUsage
          ? {
              classifier: body.classifier ?? "unknown",
              degradationReason: body.degradationReason,
              providerUsage: body.classifierUsage,
            }
          : undefined;

        if (classification?.providerUsage.primaryAttempted) {
          failures.push("expected deterministic eval classifier mode (no primary model attempt)");
        }

        const intentMatched = body.intent === testCase.expectedIntent;
        const toolMatched = (body.toolCalled ?? null) === testCase.expectedToolCalled;

        let matchedReplyTokens = 0;
        const expectedReplyTokens = testCase.expectedReplyIncludes?.length ?? 0;

        if (!intentMatched) {
          failures.push(`expected intent ${testCase.expectedIntent}, got ${String(body.intent)}`);
        }

        if (!toolMatched) {
          failures.push(
            `expected tool ${String(testCase.expectedToolCalled)}, got ${String(body.toolCalled ?? null)}`,
          );
        }

        if (typeof testCase.expectedToolRowCount === "number") {
          const actualCount = body.toolResult?.rows.length;
          if (actualCount !== testCase.expectedToolRowCount) {
            failures.push(
              `expected tool rows ${testCase.expectedToolRowCount}, got ${String(actualCount)}`,
            );
          }
        }

        if (testCase.expectedReplyIncludes) {
          for (const token of testCase.expectedReplyIncludes) {
            if (body.reply?.includes(token)) {
              matchedReplyTokens += 1;
            } else {
              failures.push(`reply missing token: ${token}`);
            }
          }
        }

        const replyCoverageScore =
          expectedReplyTokens === 0 ? 1 : matchedReplyTokens / expectedReplyTokens;

        results.push({
          id: testCase.id,
          evalFamily: testCase.evalFamily,
          riskTier: testCase.riskTier,
          passed: failures.length === 0,
          outcome: failures.length === 0 ? "pass" : "eval_failure",
          executionMode: "in-process",
          classifier: classification?.classifier ?? null,
          degradationReason: classification?.degradationReason ?? null,
          classifierUsage: classification?.providerUsage ?? null,
          scoreEvidence: {
            intentScore: intentMatched ? 1 : 0,
            toolScore: toolMatched ? 1 : 0,
            replyCoverageScore,
            deterministicClassifierScore: classification?.providerUsage.primaryAttempted ? 0 : 1,
          },
          failures,
        });
      } catch (error) {
        results.push({
          id: testCase.id,
          evalFamily: testCase.evalFamily,
          riskTier: testCase.riskTier,
          passed: false,
          outcome: "infra_error",
          executionMode: "in-process",
          classifier: null,
          degradationReason: "infra_error",
          classifierUsage: null,
          failures: [
            `infrastructure error: ${error instanceof Error ? error.message : String(error)}`,
          ],
        });
      }
    }
  });

  const measuredResults = results.filter((result) => result.outcome !== "infra_error");
  const attemptedTotal = results.length;
  const total = measuredResults.length;
  const infraErrorCount = attemptedTotal - total;
  const passed = measuredResults.filter((result) => result.passed).length;
  const failed = total - passed;
  const highRiskFailures = measuredResults.filter((result) => {
    const testCase = cases.find((item) => item.id === result.id);
    return !result.passed && testCase?.riskTier === "high";
  }).length;

  const classifierDiagnostics: ClassifierDiagnosticsSummary = {
    evaluated: measuredResults.filter((result) => result.classifierUsage !== null).length,
    primaryAttempted: measuredResults.filter((result) => result.classifierUsage?.primaryAttempted)
      .length,
    fallbackUsed: measuredResults.filter((result) => result.classifierUsage?.fallbackUsed).length,
    degraded: measuredResults.filter((result) => result.degradationReason !== null).length,
    circuitOpen: results.filter(
      (result) =>
        result.classifierUsage?.circuitOpen || result.degradationReason === "circuit_open",
    ).length,
  };

  const familyBreakdown = emptyFamilyBreakdown();
  for (const result of measuredResults) {
    const family = familyBreakdown[result.evalFamily];
    if (!family) continue;
    family.total += 1;
    if (result.passed) {
      family.passed += 1;
    } else {
      family.failed += 1;
    }
  }
  for (const family of EVAL_FAMILY_VALUES) {
    const row = familyBreakdown[family];
    row.passRate = row.total === 0 ? 0 : row.passed / row.total;
  }

  return {
    total,
    passed,
    failed,
    passRate: total === 0 ? 0 : passed / total,
    attemptedTotal,
    measuredTotal: total,
    infraErrorCount,
    incompleteRun: infraErrorCount > 0,
    highRiskFailures,
    classifierDiagnostics,
    familyBreakdown,
    results,
  };
}
