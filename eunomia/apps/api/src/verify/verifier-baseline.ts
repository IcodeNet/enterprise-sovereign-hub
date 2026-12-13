/**
 * Runs the baseline cases (baseline-cases.ts) through today's checks and
 * builds the baseline report: per-case verdicts and counts by verdict. It
 * calls the checks exactly as the turn pipeline and the eval suites do and
 * changes nothing about how they decide.
 *
 * The report is deterministic: no clock, no randomness, no network and no
 * model, so running it twice on the same code gives the same bytes. That is
 * what makes the committed copy a baseline: a changed byte means a changed
 * verdict (or a changed case).
 */
import type { AgentRunResult } from "../agent/eunomia-agent.js";
import { answerCompleteness } from "./answer-completeness.js";
import { BASELINE_CASES, type BaselineCase, type CaseEvidence } from "./baseline-cases.js";
import { gradeGrounding } from "./grounding.js";
import { claimsVerifier, groundingVerifier, jointSplitVerifier } from "./live-grounding.js";
import { VERIFIER_SET_IDS, VERIFIER_SET_VERSION, type VerifierSetId } from "./verifier-set.js";

export interface CaseVerdict {
  passed: boolean;
  category: string;
  reason: string;
}

/** The smallest run result the live checks accept: they read only the tool result and the goal. */
function runResultOf(reply: string, evidence: CaseEvidence): AgentRunResult {
  return {
    intent: "coverage",
    reply,
    toolCalled: null,
    classifier: "rule",
    toolResult: { title: evidence.title, rows: evidence.rows },
    hints: [],
    ...(evidence.goalFacts ? { goalFacts: evidence.goalFacts } : {}),
  };
}

const LIVE = {
  "grounding-figures": groundingVerifier,
  "joint-split-explained": jointSplitVerifier,
  "claims-supported": claimsVerifier,
} as const;

/** Today's verdict for one case. */
export async function runCase(c: BaselineCase): Promise<CaseVerdict> {
  switch (c.check) {
    case "grounding-grader": {
      const graded = gradeGrounding(c.input);
      return { passed: graded.passed, category: graded.category, reason: graded.reason };
    }
    case "answer-completeness": {
      const verdict = answerCompleteness(c.question, {
        reply: c.reply,
        toolResult: c.rows ? { rows: c.rows } : null,
      });
      return { passed: verdict.passed, category: verdict.category, reason: verdict.reason };
    }
    default: {
      const verdict = await LIVE[c.check].check(c.reply, runResultOf(c.reply, c.evidence));
      return { passed: verdict.passed, category: verdict.category, reason: verdict.reason };
    }
  }
}

export interface BaselineReport {
  report: "eunomia-verifier-baseline";
  verifierSetVersion: string;
  /** How to rebuild this file; see docs/industrialisation/15-e05-verifier-baseline.md. */
  regenerate: string;
  totals: {
    cases: number;
    passed: number;
    refused: number;
    knownFailures: number;
    /** Cases whose verdict today differs from the one the case table records. */
    unexpected: number;
  };
  /** Per check: cases, and how many got each verdict category ("none" is a pass). */
  byCheck: Record<VerifierSetId, { cases: number; byCategory: Record<string, number> }>;
  knownFailures: Record<string, string[]>;
  cases: Array<{
    id: string;
    check: VerifierSetId;
    title: string;
    passed: boolean;
    category: string;
    reason: string;
    matchesExpected: boolean;
    knownFailure: string | null;
  }>;
}

export const REGENERATE_COMMAND = "pnpm --filter @eunomia/api verifier:baseline";

/** Sorted keys, so the JSON never depends on the order things were counted in. */
function sortedRecord<T>(entries: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
}

export async function buildBaselineReport(
  cases: readonly BaselineCase[] = BASELINE_CASES,
): Promise<BaselineReport> {
  const rows: BaselineReport["cases"] = [];
  for (const c of cases) {
    const verdict = await runCase(c);
    rows.push({
      id: c.id,
      check: c.check,
      title: c.title,
      ...verdict,
      matchesExpected:
        verdict.passed === c.expected.passed && verdict.category === c.expected.category,
      knownFailure: c.knownFailure ?? null,
    });
  }
  const byCheck = Object.fromEntries(
    VERIFIER_SET_IDS.map((id) => {
      const mine = rows.filter((row) => row.check === id);
      const byCategory: Record<string, number> = {};
      for (const row of mine) byCategory[row.category] = (byCategory[row.category] ?? 0) + 1;
      return [id, { cases: mine.length, byCategory: sortedRecord(byCategory) }];
    }),
  ) as BaselineReport["byCheck"];
  const knownFailures: Record<string, string[]> = {};
  for (const row of rows) {
    if (row.knownFailure) (knownFailures[row.knownFailure] ??= []).push(row.id);
  }
  return {
    report: "eunomia-verifier-baseline",
    verifierSetVersion: VERIFIER_SET_VERSION,
    regenerate: REGENERATE_COMMAND,
    totals: {
      cases: rows.length,
      passed: rows.filter((row) => row.passed).length,
      refused: rows.filter((row) => !row.passed).length,
      knownFailures: rows.filter((row) => row.knownFailure).length,
      unexpected: rows.filter((row) => !row.matchesExpected).length,
    },
    byCheck,
    knownFailures: sortedRecord(knownFailures),
    cases: rows,
  };
}

/** The report as committed: two-space JSON and a final newline. */
export const serializeReport = (report: BaselineReport) => `${JSON.stringify(report, null, 2)}\n`;
