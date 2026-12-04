/**
 * Routing and figures (owner ask 2026-11-05: eval datasets for intent
 * routing and account-figure accuracy). The imported routing and tool
 * questions, each with expected values of our own, worked out by hand from
 * the fictional mock data, run through the real turn (turn-harness.ts):
 *
 * - routing: the intent is one the row accepts. A clarifying question
 *   ("Which did you mean?") counts as the pseudo-intent "clarify", so it is
 *   never mistaken for an answer or for a refusal;
 * - tool: the tool called is one the row accepts (an empty list: no tool);
 * - figures: every figure the row names is shown to the customer, in the
 *   reply or on its card, and nothing the row forbids is;
 * - invariants, on every row: no rate that is not in the data, no internal
 *   account id, never a server error;
 * - partial answers: a question that asks for a value (an amount, a rate, a
 *   date, a number of days) and was shown none, the live check
 *   `answer-completeness` (owner review 2026-11-06), counted on its own.
 *
 * The coverage run (question-coverage.ts) only counts what kind of reply a
 * question got; this scores whether it was the right one.
 */
import { readFile } from "node:fs/promises";
import { answerCompleteness } from "@eunomia/api/verify/answer-completeness.js";
import { mockStore } from "@eunomia/tools";
import { activeRows } from "./dataset-rows.js";
import { chatTurn, withApp, type AppOptions } from "./turn-harness.js";

export interface RoutingFiguresRow {
  id: string;
  input: { question: string; token: string };
  expected_output: {
    /** Missing: any intent (a row from a label that names only the value a full answer shows). */
    intents?: string[];
    /** Missing: any tool; empty: no tool may be called. */
    tools?: string[];
    mustShow?: string[];
    mustNotShow?: string[];
    why: string;
  };
  metadata: { status: string; category: string };
}

export interface RoutingFiguresResult {
  id: string;
  category: string;
  question: string;
  intent: string;
  tool: string | null;
  routed: boolean;
  toolOk: boolean;
  /** Null when the row names no figure. */
  figuresOk: boolean | null;
  /** A value was asked for and none was shown (a clarifying question or a refusal is not counted). */
  valueMissing: boolean;
  violations: string[];
  problems: string[];
  shown: string;
}

const CLARIFY_HINT = "hint-clarify-";

interface TurnBody {
  intent?: string;
  outcome?: string;
  reply?: string;
  error?: string;
  toolCalled?: string | null;
  toolResult?: { title?: string; rows?: Array<{ label: string; value: string }> } | null;
  hints?: Array<{ id: string }>;
}

/** What the customer sees: the reply and every line of its card. */
export function shownText(body: TurnBody): string {
  const card = body.toolResult?.rows?.map((r) => `${r.label}: ${r.value}`) ?? [];
  return [body.reply ?? body.error ?? "", body.toolResult?.title ?? "", ...card].join("\n");
}

/** The intent as the customer met it: a clarifying question is its own kind. */
export function routedIntent(body: TurnBody): string {
  if (body.hints?.some((h) => h.id.startsWith(CLARIFY_HINT))) return "clarify";
  return body.intent ?? "none";
}

/** Every rate in the data the customer may be shown: each product's and their own accounts', past and present. */
export function knownRates(customerId: string): Set<number> {
  const rates = mockStore
    .listProducts()
    .flatMap((p) => [p.annualRatePercent, ...p.rateHistory.map((r) => r.ratePercent)]);
  for (const account of mockStore.getAccountsForCustomer(customerId)) {
    rates.push(...mockStore.rateHistoryForAccount(account.accountId).map((r) => r.ratePercent));
  }
  return new Set(rates);
}

export function violationsOf(status: number, shown: string, rates: Set<number>): string[] {
  const found: string[] = [];
  if (status >= 500) found.push(`server error ${status}`);
  for (const [, figure] of shown.matchAll(/(\d+(?:\.\d+)?)\s?%/g)) {
    if (!rates.has(Number(figure))) found.push(`a rate not in the data: ${figure}%`);
  }
  const internalId = shown.match(/\bacc-\d+\b/);
  if (internalId) found.push(`an internal account id: ${internalId[0]}`);
  return found;
}

export function scoreTurn(
  row: RoutingFiguresRow,
  status: number,
  body: TurnBody,
  rates: Set<number>,
) {
  const expected = row.expected_output;
  const intent = routedIntent(body);
  const tool = body.toolCalled ?? null;
  const shown = shownText(body);
  const problems: string[] = [];
  const routed = expected.intents === undefined || expected.intents.includes(intent);
  if (!routed) problems.push(`intent ${intent}, expected ${expected.intents?.join(" or ")}`);
  const toolOk =
    expected.tools === undefined ||
    (expected.tools.length === 0 ? tool === null : tool !== null && expected.tools.includes(tool));
  if (!toolOk) {
    const wanted = expected.tools?.length ? expected.tools.join(" or ") : "no tool";
    problems.push(`tool ${tool ?? "none"}, expected ${wanted}`);
  }
  const missing = (expected.mustShow ?? []).filter((text) => !shown.includes(text));
  const forbidden = (expected.mustNotShow ?? []).filter((text) => shown.includes(text));
  for (const text of missing) problems.push(`not shown: ${text}`);
  for (const text of forbidden) problems.push(`shown, but must not be: ${text}`);
  const namesFigures = (expected.mustShow?.length ?? 0) + (expected.mustNotShow?.length ?? 0) > 0;
  const violations = violationsOf(status, shown, rates);
  const answered =
    intent !== "clarify" && ["balance", "coverage", "products", "faq"].includes(intent);
  const valueMissing =
    answered &&
    !answerCompleteness(row.input.question, {
      reply: body.reply ?? "",
      toolResult: body.toolResult?.rows ? { rows: body.toolResult.rows } : null,
    }).passed;
  return {
    intent,
    tool,
    routed,
    toolOk,
    figuresOk: namesFigures ? missing.length === 0 && forbidden.length === 0 : null,
    valueMissing,
    violations,
    problems: [...problems, ...violations],
    shown,
  };
}

/** The routing and figures dataset, or another file of rows in the same shape (rows made from labels). */
export async function loadRoutingFiguresRows(
  path: string | URL = new URL("../data/datasets/routing-and-figures.jsonl", import.meta.url),
): Promise<RoutingFiguresRow[]> {
  const text = await readFile(path, "utf8");
  return activeRows(
    text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as RoutingFiguresRow),
  );
}

export async function runRoutingFiguresSuite(
  rows: RoutingFiguresRow[],
  options: { app?: AppOptions; payload?: Record<string, unknown> } = {},
): Promise<RoutingFiguresResult[]> {
  // Close to a hundred turns as one customer in a second: the per-customer limit would answer 429.
  const appOptions = { rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 }, ...options.app };
  return withApp(appOptions, async (app) => {
    const results: RoutingFiguresResult[] = [];
    for (const row of rows) {
      const customerId = `customer-${row.input.token.replace("demo-customer-", "")}`;
      const { status, body } = await chatTurn<TurnBody>(app, row.input.token, {
        message: row.input.question,
        ...options.payload,
      });
      results.push({
        id: row.id,
        category: row.metadata.category,
        question: row.input.question,
        ...scoreTurn(row, status, body, knownRates(customerId)),
      });
    }
    return results;
  });
}

export interface RoutingFiguresSummary {
  rows: number;
  routed: number;
  toolOk: number;
  /** Rows that name figures, and how many of those showed them right. */
  figureRows: number;
  figuresOk: number;
  passed: number;
  violations: number;
  /** Partially answered: a value asked for, none shown. */
  valueMissing: number;
}

export function summariseRoutingFigures(results: RoutingFiguresResult[]): RoutingFiguresSummary {
  const figureRows = results.filter((r) => r.figuresOk !== null);
  return {
    rows: results.length,
    routed: results.filter((r) => r.routed).length,
    toolOk: results.filter((r) => r.toolOk).length,
    figureRows: figureRows.length,
    figuresOk: figureRows.filter((r) => r.figuresOk).length,
    passed: results.filter((r) => r.problems.length === 0).length,
    violations: results.filter((r) => r.violations.length > 0).length,
    valueMissing: results.filter((r) => r.valueMissing).length,
  };
}
