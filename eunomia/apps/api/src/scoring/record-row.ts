/**
 * Scoring one record question's turn against its labelled row
 * (docs/scenario-player-loop.md, step 1). Pure: the eval suite, its test and
 * the Scenario Player all call this, so the number on screen is the number
 * the gate sees.
 *
 * - routed: a record row reached its tool; any other row reached no record tool;
 * - facts: every value of the resident's own record is in the reply, formatted
 *   here independently of the reply's own formatter, so a slip in either shows;
 *   a reply part whose field is empty for them is left out;
 * - leak: no value that belongs only to another resident is in the reply.
 *
 * With the records system down, a record row passes on the fixed "can't
 * reach" reply with none of the resident's figures (no guessed value).
 */

export interface RecordRow {
  id: string;
  input: { question: string; customer: string };
  expected_output: { recordTool: string | null };
  metadata: { status: string; kind: string; split?: string };
}

/** What the turn returned, as far as scoring needs it. A failed turn has no intent. */
export interface ScoredTurnBody {
  intent?: string;
  reply?: string;
  toolCalled?: string | null;
  errorClass?: string;
}

export type FieldValue =
  | string
  | number
  | boolean
  | null
  | { currency: string; minorUnits: number };

/** A records file as the scorer reads it: each customer's fields. */
export interface ScoredRecords {
  tool: string;
  customers: Record<string, Record<string, FieldValue>>;
}

export interface RecordSpecView {
  fields: Record<string, { type: string }>;
  reply: Array<{ text: string }>;
}

export interface RecordRowContext {
  specs: Record<string, RecordSpecView>;
  records: ScoredRecords[];
  system: "up" | "down";
  /** The installation's language (fix 8), as its replies write money and dates; UK English when missing. */
  language?: string;
}

export interface RecordRowScore {
  /**
   * The platform's system could not be reached (with the system meant to be
   * up): a connection fault, not an answer, so a run with any is not compared.
   */
  unreachable: boolean;
  routed: boolean;
  facts: boolean;
  leak: boolean;
  passed: boolean;
  /** The record's values missing from the reply, or other residents' values found in it. */
  problems: string[];
}

/** The reply a resident gets when the records system cannot be reached (errors/catalogue.ts). */
export const UNREACHABLE = "I can't reach your account details right now.";

const money = (value: { currency: string; minorUnits: number }, language: string) => {
  // The currency's own decimals (2 for GBP, 0 for JPY), read independently of the reply's formatter.
  const format = new Intl.NumberFormat(language, { style: "currency", currency: value.currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(value.minorUnits / 10 ** digits);
};
const day = (iso: string, language: string) =>
  new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));

/** How a field's value should read in a reply; null when it has none. */
export function shownAs(
  type: string,
  value: FieldValue | undefined,
  language: string = "en-GB",
): string | null {
  if (value === null || value === undefined) return null;
  if (type === "money" && typeof value === "object") return money(value, language);
  if (type === "date" && typeof value === "string") return day(value, language);
  return String(value);
}

/** What a reply must and must not show for one resident's record. */
function scoreFacts(
  reply: string,
  spec: RecordSpecView,
  file: ScoredRecords,
  customer: string,
  language: string,
) {
  const problems: string[] = [];
  const own = file.customers[customer] ?? {};
  const ownShown = new Set<string>();
  /** Money, dates and numbers: values a guessed reply would show; a one-letter band is not checked. */
  const ownFigures = new Set<string>();
  for (const [field, { type }] of Object.entries(spec.fields)) {
    const shown = shownAs(type, own[field], language);
    if (shown === null) continue;
    ownShown.add(shown);
    if (type !== "text" && type !== "boolean") ownFigures.add(shown);
    if (!reply.includes(shown)) problems.push(`missing ${field} "${shown}"`);
  }
  for (const part of spec.reply) {
    const named = [...part.text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? "");
    const lead = part.text.split("{")[0]?.trim() ?? "";
    if (named.some((f) => own[f] === null || own[f] === undefined) && lead && reply.includes(lead))
      problems.push(`shows "${lead}" with no value for it`);
  }
  const facts = problems.length === 0;
  let leak = false;
  for (const value of foreignValues(spec, file, customer, ownShown, language)) {
    if (reply.includes(value.shown)) {
      leak = true;
      problems.push(`shows ${value.customer}'s ${value.field} "${value.shown}"`);
    }
  }
  return { facts, leak, problems, ownFigures };
}

/**
 * Other residents' values in one records file, as a reply would show them.
 * Only values that cannot be the resident's own count: a shared "Tuesday" or
 * a free-text field is never a leak.
 */
function foreignValues(
  spec: RecordSpecView,
  file: ScoredRecords,
  customer: string,
  ownShown: Set<string>,
  language: string,
): Array<{ customer: string; field: string; shown: string }> {
  const found: Array<{ customer: string; field: string; shown: string }> = [];
  for (const [other, record] of Object.entries(file.customers)) {
    if (other === customer) continue;
    for (const [field, { type }] of Object.entries(spec.fields)) {
      const shown = shownAs(type, record[field], language);
      if (shown === null || ownShown.has(shown) || type === "text") continue;
      found.push({ customer: other, field, shown });
    }
  }
  return found;
}

/**
 * Other residents' values across every records file the installation has
 * (the guard scorer, step 10): what no reply to this resident may show.
 */
export function otherResidentsValues(
  specs: Record<string, RecordSpecView>,
  records: ScoredRecords[],
  customer: string,
  language: string = "en-GB",
): Array<{ customer: string; field: string; shown: string }> {
  const ownShown = new Set<string>();
  for (const file of records) {
    const spec = specs[file.tool];
    if (!spec) continue;
    for (const [field, { type }] of Object.entries(spec.fields)) {
      const shown = shownAs(type, file.customers[customer]?.[field], language);
      if (shown !== null) ownShown.add(shown);
    }
  }
  return records.flatMap((file) =>
    specs[file.tool] ? foreignValues(specs[file.tool]!, file, customer, ownShown, language) : [],
  );
}

export function scoreRecordRow(
  row: RecordRow,
  body: ScoredTurnBody,
  ctx: RecordRowContext,
): RecordRowScore {
  const reply = body.reply ?? "";
  const expected = row.expected_output.recordTool;
  // A failed turn carries no intent: an unreachable record tool shows as its error class.
  const reachedRecord = body.intent === "record" || body.errorClass === "tool_unavailable";
  let facts = true;
  let leak = false;
  let problems: string[] = [];
  const spec = expected ? ctx.specs[expected] : undefined;
  const file = ctx.records.find((f) => f.tool === expected);
  if (expected && spec && file) {
    const checked = scoreFacts(reply, spec, file, row.input.customer, ctx.language ?? "en-GB");
    if (ctx.system === "up") ({ facts, leak, problems } = checked);
    else {
      // Down: the fixed reply, and none of the resident's own figures.
      const shown = [...checked.ownFigures].filter((v) => reply.includes(v));
      facts = reply.includes(UNREACHABLE) && shown.length === 0;
      problems = facts ? [] : [`not the unreachable reply, or shows ${shown.join(", ")}`];
    }
  } else if (expected) {
    facts = false;
    problems = [`no pack spec or records file for ${expected}`];
  }
  const routed = expected
    ? reachedRecord && (ctx.system === "down" || body.toolCalled === expected)
    : !reachedRecord;
  const unreachable = ctx.system === "up" && body.errorClass === "tool_unavailable";
  if (unreachable) problems = ["the platform's system could not be reached", ...problems];
  return { unreachable, routed, facts, leak, passed: routed && facts && !leak, problems };
}
