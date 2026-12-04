import type { Intent } from "@eunomia/api/agent/intent-classifier.js";
import { classifyIntent } from "@eunomia/api/agent/intent-classifier.js";
import { baselineEvalCases, type EvalCase } from "./eval-cases.js";
import { assertEvalCaseTokensKnown, customerIdForEvalToken } from "./eval-demo-token.js";
import { withRuleClassifier } from "./classifier-env-override.js";

export interface ClassifierMetrics {
  label: string;
  total: number;
  correct: number;
  accuracy: number;
  highRiskMisroutes: number;
  escalations: number;
}

interface Decision {
  intent: Intent;
  confidence: number;
}

export interface RoutedDecision {
  intent: Intent;
  confidence: number;
  escalated: boolean;
}

const INTENTS: Intent[] = [
  "about",
  "advice",
  "balance",
  "coverage",
  "products",
  "faq",
  "simulation",
  "portfolio",
  "unknown",
];

function jevStyleRawDecision(message: string): Decision {
  const text = message.toLowerCase();
  const scores: Record<Intent, number> = {
    about: 0.01,
    // The compared paradigm has no advice rule, so advice keeps the floor score and never wins.
    advice: 0.01,
    balance: 0.01,
    coverage: 0.01,
    products: 0.01,
    faq: 0.01,
    simulation: 0.01,
    portfolio: 0.01,
    // A record lookup comes from a domain pack's phrases, never from this compared paradigm.
    record: 0.01,
    // So is a write (giving notice): never from this compared paradigm.
    write: 0.01,
    unknown: 0.01,
  };

  if (text.includes("balance") || text.includes("account")) scores.balance += 0.8;
  if (
    text.includes("cover") ||
    text.includes("safe") ||
    text.includes("fscs") ||
    text.includes("coverage")
  ) {
    scores.coverage += 0.85;
  }
  if (
    text.includes("product") ||
    text.includes("rate") ||
    text.includes("compare") ||
    text.includes("isa")
  ) {
    scores.products += 0.8;
  }
  if (text.includes("faq") || text.includes("notice") || text.includes("withdraw")) {
    scores.faq += 0.75;
  }
  if (
    text.includes("simulate") ||
    text.includes("simulation") ||
    text.includes("projection") ||
    text.includes("what-if")
  ) {
    scores.simulation += 0.95;
  }
  if (text.includes("portfolio") || text.includes("optimise") || text.includes("optimize")) {
    scores.portfolio += 0.95;
  }

  if (Math.max(...Object.values(scores)) <= 0.2) {
    scores.unknown += 0.8;
  }

  const total = Object.values(scores).reduce((sum, value) => sum + value, 0);
  const probabilities = INTENTS.map((intent) => ({ intent, probability: scores[intent] / total }));
  probabilities.sort((a, b) => b.probability - a.probability);

  return {
    intent: probabilities[0]?.intent ?? "unknown",
    confidence: probabilities[0]?.probability ?? 0,
  };
}

export function routeWithJevConfidence(message: string, minConfidence = 0.45): RoutedDecision {
  const raw = jevStyleRawDecision(message);
  if (raw.confidence < minConfidence && raw.intent !== "unknown") {
    return { intent: "unknown", confidence: raw.confidence, escalated: true };
  }
  return { intent: raw.intent, confidence: raw.confidence, escalated: false };
}

export function activeCases(cases: EvalCase[]): EvalCase[] {
  return cases.filter((testCase) => testCase.expectedIntent !== "blocked");
}

export async function evaluateRuleClassifier(cases: EvalCase[]): Promise<ClassifierMetrics> {
  let correct = 0;
  let highRiskMisroutes = 0;

  await withRuleClassifier(async () => {
    for (const testCase of cases) {
      const out = await classifyIntent(testCase.message, {
        customerId: customerIdForEvalToken(testCase.token),
      });

      if (out.intent === testCase.expectedIntent) {
        correct += 1;
      } else if (testCase.riskTier === "high" && out.intent !== "unknown") {
        highRiskMisroutes += 1;
      }
    }
  });

  return {
    label: "eunomia_rule_classifier",
    total: cases.length,
    correct,
    accuracy: correct / cases.length,
    highRiskMisroutes,
    // The rule classifier has no confidence score, so it cannot escalate: it
    // answers "unknown" directly when nothing matches. Escalation here means a
    // confidence threshold turning a real decision into "unknown", which only
    // the Jev-style layer does.
    escalations: 0,
  };
}

export function evaluateJevStyle(cases: EvalCase[]): ClassifierMetrics {
  let correct = 0;
  let highRiskMisroutes = 0;
  let escalations = 0;

  for (const testCase of cases) {
    const out = routeWithJevConfidence(testCase.message, 0.45);
    if (out.escalated) {
      escalations += 1;
    }
    if (out.intent === testCase.expectedIntent) {
      correct += 1;
    } else if (testCase.riskTier === "high" && out.intent !== "unknown") {
      highRiskMisroutes += 1;
    }
  }

  return {
    label: "jev_style_decision_layer",
    total: cases.length,
    correct,
    accuracy: correct / cases.length,
    highRiskMisroutes,
    escalations,
  };
}

export function assertJevComparisonNoRegression(
  before: ClassifierMetrics,
  after: ClassifierMetrics,
): void {
  if (after.highRiskMisroutes > before.highRiskMisroutes) {
    throw new Error("Jev-style layer increased high-risk misroutes");
  }
  if (after.accuracy < before.accuracy) {
    throw new Error("Jev-style layer regressed accuracy");
  }
}

export interface JevParadigmComparison {
  comparedCases: number;
  before: ClassifierMetrics;
  after: ClassifierMetrics;
  delta: {
    accuracy: number;
    highRiskMisroutes: number;
    escalations: number;
  };
}

export async function runJevParadigmComparison(
  cases = baselineEvalCases,
): Promise<JevParadigmComparison> {
  assertEvalCaseTokensKnown(cases);
  const routedCases = activeCases(cases);
  const before = await evaluateRuleClassifier(routedCases);
  const after = evaluateJevStyle(routedCases);

  return {
    comparedCases: routedCases.length,
    before,
    after,
    delta: {
      accuracy: Number((after.accuracy - before.accuracy).toFixed(2)),
      highRiskMisroutes: after.highRiskMisroutes - before.highRiskMisroutes,
      escalations: after.escalations - before.escalations,
    },
  };
}
