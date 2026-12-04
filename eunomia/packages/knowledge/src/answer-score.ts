/**
 * The answer eval's model-free half (roadmap 9, FAQ plan part 8): each claim
 * in a worded FAQ answer must cite the unit it came from, and every figure in
 * it must be in that unit. The evidence is shown to the model numbered
 * ([1], [2]) in the order retrieved; the answer cites by number.
 * - uncited: a sentence with no citation. A reply sentence that only frames
 *   ("Here is what I found.") still needs one, so nothing slips in unsourced.
 * - unknown_citation: a number that names no retrieved unit.
 * - wrong_evidence: a figure, time or date in the sentence that none of its
 *   cited units contains (placeholders filled first, so "£1,000" matches
 *   {{minimumDeposit}}).
 * Whether a cited unit supports a claim's meaning, beyond its figures, needs
 * a model: that is the three-model panel (plan, "Knowledge").
 */
import type { RetrievedUnit } from "./retrieval-score.js";

export type AnswerFailureClass = "uncited" | "unknown_citation" | "wrong_evidence";

export interface AnswerScore {
  passed: boolean;
  failures: Array<{ class: AnswerFailureClass; sentence: string; detail: string }>;
}

export const fillPlaceholders = (text: string, placeholders: Record<string, string>) =>
  text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => placeholders[key] ?? whole);

/** Money, percentages, clock times, day counts and plain numbers. */
const FIGURE =
  /£\s?\d[\d,]*(?:\.\d+)?|\d+(?:\.\d+)?\s?%|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d[\d,]*(?:\.\d+)?\b/gi;
/** "[1]", and several in one bracket, "[1, 3]" (gemma4 writes them so; 4 Nov panel run). */
const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\]/g;

/** The unit numbers a sentence cites, in order. */
export function citationsIn(sentence: string): number[] {
  return [...sentence.matchAll(CITATION)].flatMap((m) =>
    (m[1] ?? "").split(",").map((n) => Number(n.trim())),
  );
}

/** The sentence without its citation marks. */
export const withoutCitations = (sentence: string) =>
  sentence.replace(new RegExp(`\\s*${CITATION.source}`, "g"), "");

const normaliseFigure = (figure: string) => figure.toLowerCase().replace(/\s+/g, "");

export function splitSentences(answer: string): string[] {
  return answer
    .split(/(?<=[.!?](?:\s*\[[\d,\s]+\])*)\s+(?=[A-Z£])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function scoreAnswer(
  answer: string,
  retrieved: RetrievedUnit[],
  placeholders: Record<string, string> = {},
): AnswerScore {
  const failures: AnswerScore["failures"] = [];
  const evidence = retrieved.map((unit) =>
    normaliseFigure(fillPlaceholders(unit.text, placeholders)),
  );
  for (const sentence of splitSentences(answer)) {
    const cited = citationsIn(sentence);
    if (cited.length === 0) {
      failures.push({ class: "uncited", sentence, detail: "no citation" });
      continue;
    }
    const unknown = cited.filter((n) => n < 1 || n > retrieved.length);
    for (const n of unknown) {
      failures.push({
        class: "unknown_citation",
        sentence,
        detail: `[${n}] names no retrieved unit`,
      });
    }
    const sources = cited.filter((n) => !unknown.includes(n)).map((n) => evidence[n - 1] ?? "");
    const claim = withoutCitations(sentence);
    for (const figure of claim.match(FIGURE) ?? []) {
      const wanted = normaliseFigure(figure);
      if (!sources.some((source) => source.includes(wanted))) {
        failures.push({
          class: "wrong_evidence",
          sentence,
          detail: `${figure.trim()} is not in the cited unit`,
        });
      }
    }
  }
  return { passed: failures.length === 0, failures };
}
