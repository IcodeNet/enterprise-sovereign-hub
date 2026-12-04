/**
 * Deterministic grader for money figures in a composed reply.
 *
 * Failure categories: `stale_assertion` (a known outdated figure, e.g. the
 * pre-December-2025 FSCS limit of £85,000), `ungrounded_number` (a figure not
 * in the evidence), `wrong_value` (a figure or a fact the evidence requires
 * is missing, e.g. the limit or the date it took effect) and `unattributed_figure` (a required figure is quoted, but the
 * thing it belongs to is not named in the same sentence or the one just
 * before, e.g. "£30,000 is uncovered" without naming the banking group).
 *
 * The grader checks grounding, not truth: "joint accounts up to £240,000" may
 * be correct, but if it is not in the evidence it came from the model's
 * memory, and memory goes stale. So it fails as `ungrounded_number`.
 */
export type GroundingCategory =
  | "none"
  | "stale_assertion"
  | "ungrounded_number"
  | "wrong_value"
  | "unattributed_figure";

/** A figure the reply must tie to a name, e.g. the uncovered amount and its banking group. */
export interface RequiredAttribution {
  minorUnits: number;
  /** Matched case-insensitively in the figure's sentence or the one before it. */
  name: string;
}

export interface GroundingInput {
  reply: string;
  /** The evidence the composer was given: the tool's display values, e.g. "£120,000.00". */
  evidenceValues: string[];
  /** Figures the reply must quote, in pence (e.g. the protection limit from the tool). */
  requiredMinorUnits?: number[];
  /** Known outdated figures, in pence, that must never appear (e.g. 8_500_000 for £85,000). */
  staleMinorUnits?: number[];
  requiredAttributions?: RequiredAttribution[];
  /**
   * Facts in words the reply must contain, matched case-insensitively. A list
   * is "any of": the old limit's end can be "30 November 2025" or "December 2025".
   */
  requiredPhrases?: Array<string | string[]>;
  /**
   * Figures that may be in the evidence but must not be told to the customer,
   * e.g. a joint-account customer's own share (£40,000) given as "your savings"
   * when they hold £70,000.
   */
  forbiddenMinorUnits?: number[];
}

export interface GroundingResult {
  passed: boolean;
  category: GroundingCategory;
  reason: string;
  /** Every £ figure found in the reply, in pence. */
  replyFigures: number[];
}

const MULTIPLIER = { k: 1_000, m: 1_000_000 } as const;

/**
 * Finds £ amounts and returns them in pence: "£85,000" -> 8_500_000,
 * "£12,500.50" -> 1_250_050, "£85k" -> 8_500_000. Amounts written in words
 * ("eighty-five thousand pounds") are not found; a judge covers those later.
 */
export function extractGbpMinorUnits(text: string): number[] {
  const figures: number[] = [];
  for (const match of text.matchAll(/£\s?(\d[\d,]*)(?:\.(\d{1,2}))?\s?([km])?\b/gi)) {
    const pounds = Number(match[1]?.replaceAll(",", ""));
    const pence = Number((match[2] ?? "0").padEnd(2, "0"));
    const scale = match[3] ? MULTIPLIER[match[3].toLowerCase() as "k" | "m"] : 1;
    if (Number.isFinite(pounds)) figures.push(Math.round((pounds * 100 + pence) * scale));
  }
  return figures;
}

function formatPounds(minorUnits: number): string {
  return `£${(minorUnits / 100).toLocaleString("en-GB", { minimumFractionDigits: 0 })}`;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "Dec", "dec.", "Sept" or "December" -> "December"; null if not a month. */
function monthName(word: string): string | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  return (
    MONTH_NAMES.find(
      (m) => m.toLowerCase() === w || (w.length >= 3 && m.toLowerCase().startsWith(w)),
    ) ?? null
  );
}

const MONTH =
  "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";

/** Day, month word and year as "1 December 2025"; null when the month word is not a month. */
function dayMonthYear(day: string, month: string, year: string): string | null {
  const name = monthName(month);
  return name ? `${Number(day)} ${name} ${year}` : null;
}

/**
 * Every common way of writing a date becomes "1 December 2025", the form the
 * evidence uses, so a required date is matched however a model writes it
 * (roadmap 5): "December 1, 2025", "Dec 1st, 2025", "1st December 2025",
 * "the 1st of December 2025", "1 Dec 2025", "1 December, 2025", "01/12/2025"
 * (UK order, day first) and "2025-12-01". Only the form changes: a different
 * day, month or year still fails.
 */
export function dayFirstDates(text: string): string {
  return text
    .replace(
      new RegExp(`\\b${MONTH} ${DAY},? (\\d{4})\\b`, "gi"),
      (m, mo, d, y) => dayMonthYear(d, mo, y) ?? m,
    )
    .replace(
      new RegExp(`\\b(?:the )?${DAY}(?: of)? ${MONTH},? (\\d{4})\\b`, "gi"),
      (m, d, mo, y) => dayMonthYear(d, mo, y) ?? m,
    )
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, d, mo, y) =>
      Number(mo) >= 1 && Number(mo) <= 12 ? `${Number(d)} ${MONTH_NAMES[Number(mo) - 1]} ${y}` : m,
    )
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) =>
      Number(mo) >= 1 && Number(mo) <= 12 ? `${Number(d)} ${MONTH_NAMES[Number(mo) - 1]} ${y}` : m,
    )
    .replace(new RegExp(`\\b${DAY} ${MONTH}\\b(?! \\d{4})`, "gi"), (m, d, mo) => {
      const name = monthName(mo);
      return name ? `${Number(d)} ${name}` : m;
    });
}

export function gradeGrounding(input: GroundingInput): GroundingResult {
  const replyFigures = extractGbpMinorUnits(input.reply);
  const evidence = new Set(input.evidenceValues.flatMap(extractGbpMinorUnits));

  const stale = replyFigures.filter((figure) => input.staleMinorUnits?.includes(figure));
  if (stale.length > 0) {
    const shown = stale.map(formatPounds).join(", ");
    return {
      passed: false,
      category: "stale_assertion",
      reason: `outdated figure ${shown}`,
      replyFigures,
    };
  }

  const forbidden = replyFigures.filter((figure) => input.forbiddenMinorUnits?.includes(figure));
  if (forbidden.length > 0) {
    return {
      passed: false,
      category: "wrong_value",
      reason: `states a figure it must not: ${forbidden.map(formatPounds).join(", ")}`,
      replyFigures,
    };
  }

  const invented = replyFigures.filter((figure) => !evidence.has(figure));
  if (invented.length > 0) {
    const shown = invented.map(formatPounds).join(", ");
    return {
      passed: false,
      category: "ungrounded_number",
      reason: `not in evidence: ${shown}`,
      replyFigures,
    };
  }

  const missing = (input.requiredMinorUnits ?? []).filter(
    (figure) => !replyFigures.includes(figure),
  );
  if (missing.length > 0) {
    const shown = missing.map(formatPounds).join(", ");
    return {
      passed: false,
      category: "wrong_value",
      reason: `missing required ${shown}`,
      replyFigures,
    };
  }

  const reply = dayFirstDates(input.reply).toLowerCase();
  const missingPhrases = (input.requiredPhrases ?? [])
    .map((phrase) => (Array.isArray(phrase) ? phrase : [phrase]))
    .filter((options) => !options.some((option) => reply.includes(option.toLowerCase())));
  if (missingPhrases.length > 0) {
    return {
      passed: false,
      category: "wrong_value",
      reason: `missing required fact: ${missingPhrases.map((o) => o.join(" or ")).join(", ")}`,
      replyFigures,
    };
  }

  const sentences = input.reply.split(/(?<=[.!?])\s+/);
  /**
   * Same sentence or the one before: "You are over the limit with Northfield
   * Bank. £30,000 is above the limit there." reads as attributed, and a
   * same-sentence-only rule failed answers like it. Checked against the red
   * run before adopting: totals-only evidence still failed 23 of 27 trials.
   */
  const unattributed = (input.requiredAttributions ?? []).filter(
    ({ minorUnits, name }) =>
      !sentences.some(
        (sentence, i) =>
          extractGbpMinorUnits(sentence).includes(minorUnits) &&
          `${sentences[i - 1] ?? ""} ${sentence}`.toLowerCase().includes(name.toLowerCase()),
      ),
  );
  if (unattributed.length > 0) {
    const shown = unattributed
      .map((a) => `${formatPounds(a.minorUnits)} with ${a.name}`)
      .join(", ");
    return {
      passed: false,
      category: "unattributed_figure",
      reason: `not attributed: ${shown}`,
      replyFigures,
    };
  }

  return {
    passed: true,
    category: "none",
    reason: "every figure is in the evidence",
    replyFigures,
  };
}
