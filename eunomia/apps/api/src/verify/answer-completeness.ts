/**
 * "Asked for a value, got none" (owner review 2026-11-06). "What's the FSCS
 * limit?" was answered "Eligible deposits are protected up to a scheme
 * limit": true, grounded, and missing the one thing asked for. The other
 * checks look at whether what is said is supported; this one looks at
 * whether the question was answered at all, by kind of value:
 *
 * - "how long", "how much notice": a number of days, weeks, months or years;
 * - "when", "what date": a date;
 * - "what rate": a percentage;
 * - "how much", "what's the limit/balance/total/minimum": an amount in £.
 *
 * It reads what the customer was shown (the reply and the card), and never
 * judges whether the value is the right one: the grounding checks and the
 * dataset rows do that. Questions that ask for no value pass.
 */
import type { VerifierVerdict } from "@eunomia/pipeline";

export type AskedValue = "duration" | "date" | "rate" | "amount";

const ASKS: ReadonlyArray<[AskedValue, RegExp]> = [
  // Before "amount": "how much notice" asks for days, not pounds.
  ["duration", /\bhow (?:long|many (?:days|weeks|months|years))\b|\bhow much notice\b/],
  /**
   * "When" as a question, not as a conjunction: "what happens when a deposit
   * matures?" asks what happens (measured on the platform FAQ rows).
   */
  [
    "date",
    /\bwhen (?:will|does|do|did|is|are|can|could|should|would|might)\b|\b(?:what|which) (?:date|day)\b|\bby when\b/,
  ],
  ["rate", /\b(?:what|which)(?:'s| is| are)?\b[^?.!]{0,30}\b(?:rates?|aer)\b/],
  [
    "amount",
    /\bhow much\b|\b(?:what|what's|whats)\b[^?.!]{0,25}\b(?:limit|balance|total|minimum|maximum)\b/,
  ],
];

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";

const SHOWS: Record<AskedValue, RegExp> = {
  // "Most accounts open the same working day" answers "how long?" without a number.
  duration:
    /\b\d+\s?(?:working\s)?(?:days?|weeks?|months?|years?)\b|\b(?:same|next) (?:working |business )?day\b|\bimmediately\b|\binstantly\b/,
  date: new RegExp(`\\b\\d{1,2} (?:${MONTHS})\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\btoday\\b|\\bnow\\b`),
  rate: /\d+(?:\.\d+)?\s?%/,
  amount: /£\s?\d/,
};

/** The kind of value a question asks for, or null when it asks for none. */
export function askedValue(message: string): AskedValue | null {
  const text = message.toLowerCase();
  return ASKS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

interface ShownResult {
  reply: string;
  toolResult?: { rows: Array<{ label: string; value: string }> } | null;
}

/** Whether the customer was shown a value of the kind their question asked for. */
export function answerCompleteness(message: string, result: ShownResult): VerifierVerdict {
  const base = { verifierId: "answer-completeness", kind: "deterministic" as const };
  const asked = askedValue(message);
  if (asked === null) {
    return { ...base, passed: true, category: "none", reason: "the question asks for no value" };
  }
  const shown = [
    result.reply,
    ...(result.toolResult?.rows ?? []).map((row) => `${row.label}: ${row.value}`),
  ]
    .join("\n")
    .toLowerCase();
  return SHOWS[asked].test(shown)
    ? { ...base, passed: true, category: "none", reason: `a ${asked} was asked for and shown` }
    : {
        ...base,
        passed: false,
        category: "value_missing",
        reason: `the question asks for a ${asked} and none was shown (partially answered)`,
      };
}
