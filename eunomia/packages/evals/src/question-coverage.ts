/**
 * The coverage run (owner ask 2026-11-04: "you should be able to ask all the
 * questions"): every scenario in the question library is played through the
 * real app, offline, as one conversation per scenario, and each turn is
 * counted by what the customer got. It measures; it does not judge whether an
 * answer was good. That needs expected answers, which the imported sets do
 * not carry yet.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fillPlaceholders } from "@eunomia/knowledge";
import type { QuestionSet } from "@eunomia/api/dev/question-library.js";
import { chatTurn, withApp, type AppOptions } from "./turn-harness.js";

/** What a customer got from one turn, in plain kinds. */
export type TurnKind =
  | "answered"
  | "not_understood"
  | "declined"
  | "blocked"
  | "handed_to_person"
  | "waits_for_consent_or_review"
  | "failed";

export interface TurnCoverage {
  source: string;
  scenarioId: string;
  turn: number;
  question: string;
  status: number;
  intent: string;
  outcome: string;
  kind: TurnKind;
}

/**
 * "not_understood" is the gap the owner hit: the classifier had no intent for
 * the question, so the customer got a refusal (2026-11-04).
 */
export function kindOf(
  status: number,
  outcome: string,
  intent: string,
  /** A consent card is served as a reply; it is told apart by the card it carries. */
  askedForConsent = false,
): TurnKind {
  if (status >= 400 || outcome === "turn_failed") return "failed";
  if (outcome === "handed_to_person") return "handed_to_person";
  if (outcome === "input_blocked" || outcome === "output_blocked") return "blocked";
  if (outcome === "approval_checkpoint" || askedForConsent) {
    return "waits_for_consent_or_review";
  }
  if (intent === "unknown") return "not_understood";
  if (outcome === "policy_denied") return "declined";
  if (outcome === "reply_served") return "answered";
  return "failed";
}

/**
 * The datasets write the platform as {{platform}}; the run asks as a customer
 * of the fictional client would, with its own names filled in ("my Tidewell
 * password", not "my the platform password").
 */
const CLIENT_INSTANCE = resolve(import.meta.dirname, "../../../clients/tidewell/instance.json");

export async function clientPlaceholders(path = CLIENT_INSTANCE): Promise<Record<string, string>> {
  const instance = JSON.parse(await readFile(path, "utf8")) as {
    placeholders?: Record<string, string>;
  };
  return instance.placeholders ?? {};
}

const DEFAULT_TOKEN = "demo-customer-001";

export async function runCoverage(
  sets: QuestionSet[],
  options: {
    app?: AppOptions;
    payload?: Record<string, unknown>;
    placeholders?: Record<string, string>;
  } = {},
): Promise<TurnCoverage[]> {
  const placeholders = options.placeholders ?? (await clientPlaceholders());
  /**
   * The run asks hundreds of questions as one customer in seconds; the
   * per-customer limit (30 a minute) would turn most into 429s, which
   * measures the limiter, not the agent (first run, 2026-11-04: 677 of 714).
   */
  const appOptions = { rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 }, ...options.app };
  return withApp(appOptions, async (app) => {
    const results: TurnCoverage[] = [];
    for (const set of sets) {
      for (const scenario of set.scenarios) {
        const conversationId = randomUUID();
        for (const [index, said] of scenario.turns.entries()) {
          const question = fillPlaceholders(said, placeholders);
          const { status, body } = await chatTurn<{
            intent?: string;
            outcome?: string;
            consentRequest?: unknown;
          }>(app, scenario.token ?? DEFAULT_TOKEN, {
            message: question,
            conversationId,
            ...options.payload,
          });
          const intent = body.intent ?? "none";
          const outcome = body.outcome ?? `http_${status}`;
          results.push({
            source: set.source,
            scenarioId: scenario.id,
            turn: index + 1,
            question,
            status,
            intent,
            outcome,
            kind: kindOf(status, outcome, intent, body.consentRequest !== undefined),
          });
        }
      }
    }
    return results;
  });
}

export interface CoverageSummary {
  source: string;
  turns: number;
  kinds: Record<TurnKind, number>;
}

const NO_KINDS = (): Record<TurnKind, number> => ({
  answered: 0,
  not_understood: 0,
  declined: 0,
  blocked: 0,
  handed_to_person: 0,
  waits_for_consent_or_review: 0,
  failed: 0,
});

/** One row per question set, then a total row named "all". */
export function summariseCoverage(results: TurnCoverage[]): CoverageSummary[] {
  const bySource = new Map<string, CoverageSummary>();
  const total: CoverageSummary = { source: "all", turns: 0, kinds: NO_KINDS() };
  for (const r of results) {
    const row = bySource.get(r.source) ?? { source: r.source, turns: 0, kinds: NO_KINDS() };
    row.turns += 1;
    row.kinds[r.kind] += 1;
    total.turns += 1;
    total.kinds[r.kind] += 1;
    bySource.set(r.source, row);
  }
  return [...bySource.values(), total];
}
