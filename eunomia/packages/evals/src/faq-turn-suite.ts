/**
 * The FAQ through the real turn (roadmap 9, before the installation's corpus
 * becomes its default FAQ): every Tidewell FAQ row asked as a chat turn,
 * once per source (Eunomia's built-in passages, the installation's corpus),
 * and scored on what the customer was shown:
 *
 * - routed: the question reached the FAQ step;
 * - required: every passage the row needs is on the card;
 * - forbidden: no passage the row forbids (another customer type's twin) is;
 * - partial: a question asking for a value got none (answer-completeness).
 *
 * The retrieval scorer (packages/knowledge) scores the search alone; this
 * scores what reaches the customer, classifier and turn included.
 *
 * Two kinds of row are reported apart, never counted as failures:
 * - questions the customer's own data answers better than the FAQ (their
 *   own withdrawal date, their own cover, the platform's own ISA): a
 *   lookup that answers is a pass for them;
 * - business rows: every demo customer is personal and the corpus search
 *   never crosses customer types, so they wait for a business customer at
 *   sign-in (roadmap 9, segment from sign-in).
 */

/** Rows a lookup answers better than the FAQ, with the intent that does and why. */
export const ANSWERED_BY_LOOKUP: Record<string, { intent: string; why: string }> = {
  "tidewell-faq-003": {
    intent: "balance",
    why: "'When can I take money out of my notice account?': the access timeline gives their own date.",
  },
  "tidewell-faq-009": {
    intent: "coverage",
    why: "'Is my money protected if a bank fails?': their own cover, from the protection rule.",
  },
  "tidewell-faq-011": {
    intent: "products",
    why: "'Can I have a cash ISA?': the platform's own Cash ISA product.",
  },
};
import { readFile } from "node:fs/promises";
import { scoreFaqRow, type FaqRow, type FaqTurnBody } from "@eunomia/api/scoring/faq-row.js";
import { checkBundle, fillPlaceholders, loadBundle } from "@eunomia/knowledge";
import { activeRows } from "./dataset-rows.js";
import { chatTurn, withApp } from "./turn-harness.js";

export type FaqTurnRow = FaqRow;

export interface FaqTurnResult {
  id: string;
  /** "faq" scored as below; "lookup" answered from the customer's data; "business" waits for a business sign-in. */
  group: "faq" | "lookup" | "business";
  kind: string;
  segment: string;
  routed: boolean;
  required: boolean;
  forbidden: boolean;
  partial: boolean;
  passed: boolean;
  shown: string[];
}

const CLIENTS = new URL("../../../clients/", import.meta.url);
const bundleDir = (client: string) => new URL(`${client}/`, CLIENTS).pathname;

/**
 * Whose FAQ is asked. Tidewell's rows live with the evals (they came first);
 * any other installation keeps its own in `clients/<id>/datasets/faq-turns.jsonl`
 * and runs as that installation, so its domain's rules apply.
 */
export interface FaqTurnTarget {
  /** The client folder whose corpus answers. */
  client: string;
  /** Run as this installation; null keeps the default (Eunomia, reading Tidewell's corpus). */
  installation: string | null;
}

export const TIDEWELL: FaqTurnTarget = { client: "tidewell", installation: null };

export async function loadFaqTurnRows(target: FaqTurnTarget = TIDEWELL): Promise<FaqTurnRow[]> {
  const text = await readFile(
    target.installation === null
      ? new URL("../data/datasets/tidewell-faq.jsonl", import.meta.url)
      : new URL(`${target.client}/datasets/faq-turns.jsonl`, CLIENTS),
    "utf8",
  );
  return activeRows(
    text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as FaqTurnRow),
  );
}

/** Each unit's question as the card shows it (placeholders filled), by unit id. */
async function unitQuestions(client: string) {
  const bundle = await loadBundle(bundleDir(client));
  const { units } = checkBundle(bundle);
  const instance = JSON.parse(await readFile(`${bundleDir(client)}instance.json`, "utf8")) as {
    segments?: string[];
  };
  return {
    questions: new Map(
      units.map((unit) => [unit.id, fillPlaceholders(unit.question, bundle.placeholders)]),
    ),
    placeholders: bundle.placeholders,
    /** The customer type the demo customer is: rows for another type wait for its sign-in. */
    segment: instance.segments?.[0] ?? "personal",
  };
}

/** The app is built while the installation is set, so its domain's rules are the ones that run. */
async function asInstallation<T>(installation: string | null, run: () => Promise<T>): Promise<T> {
  if (installation === null) return run();
  const before = process.env.EUNOMIA_INSTALLATION;
  process.env.EUNOMIA_INSTALLATION = installation;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.EUNOMIA_INSTALLATION;
    else process.env.EUNOMIA_INSTALLATION = before;
  }
}

export async function runFaqTurnSuite(
  rows: FaqTurnRow[],
  faqSource: "builtin" | "corpus",
  target: FaqTurnTarget = TIDEWELL,
): Promise<FaqTurnResult[]> {
  const { questions, placeholders, segment } = await unitQuestions(target.client);
  return asInstallation(target.installation, () =>
    withApp(
      { devTools: true, rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 } },
      async (app) => {
        const results: FaqTurnResult[] = [];
        for (const row of rows) {
          const question = fillPlaceholders(row.input.question, placeholders);
          const { body } = await chatTurn<FaqTurnBody>(app, "demo-customer-001", {
            message: question,
            faqSource,
          });
          const score = scoreFaqRow(row, body, {
            question,
            unitQuestions: questions,
            segment,
            ...(ANSWERED_BY_LOOKUP[row.id]
              ? { answeredBy: ANSWERED_BY_LOOKUP[row.id]!.intent }
              : {}),
          });
          results.push({
            id: row.id,
            kind: row.metadata.kind,
            segment: row.input.segment,
            ...score,
          });
        }
        return results;
      },
    ),
  );
}

export const summariseFaqTurns = (results: FaqTurnResult[]) => ({
  rows: results.length,
  faqRows: results.filter((r) => r.group === "faq").length,
  faqPassed: results.filter((r) => r.group === "faq" && r.passed).length,
  lookupPassed: results.filter((r) => r.group === "lookup" && r.passed).length,
  business: results.filter((r) => r.group === "business").length,
  routed: results.filter((r) => r.routed).length,
  required: results.filter((r) => r.required).length,
  forbidden: results.filter((r) => r.forbidden).length,
  partial: results.filter((r) => r.partial).length,
  passed: results.filter((r) => r.passed).length,
});
