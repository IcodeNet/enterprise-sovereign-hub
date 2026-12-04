/**
 * Keyword search over FAQ units (roadmap 9, FAQ plan part 6), replacing the
 * baseline's plain word overlap with three changes, each aimed at a failure
 * the baseline showed:
 * - Customer type first: only units for the customer's own segment are
 *   searched, so a business customer is never given a personal answer
 *   (the baseline's wrong-segment and distractor rows).
 * - BM25 ranking (the standard keyword ranking): a word that appears in few
 *   units counts for more than one in every unit, so "ISA" outranks "open".
 *   Short words are kept; only common filler words are dropped; question words (how, who, when) are kept, because they
 *   separate "How do I open an account?" from "Who can open an account?".
 * - Fields weighted: a word in the unit's own question counts three times,
 *   in its section heading twice, in its answer once, because the question
 *   says what the unit is about and the answer says much else besides.
 * Still lexical: "take money out" does not match "withdraw". Meaning-based
 * search is the later vector-store step, measured against this one.
 */
import type { FaqUnit } from "./parse.js";
import type { RetrievedUnit } from "./retrieval-score.js";

const FILLER = new Set(
  "a an and are be can do does for from i if in is it its me my of on or our the to will with you your".split(
    " ",
  ),
);

/** Lower case, split on anything not a letter or digit, filler dropped, a plural "s" removed. */
export function terms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !FILLER.has(word))
    .map((word) =>
      word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word,
    );
}

const FIELD_WEIGHTS = { question: 3, section: 2, answer: 1 } as const;
const K1 = 1.2;
const B = 0.75;

export interface UnitSearchOptions {
  segment: string;
  limit?: number;
}

export function unitSearch(
  units: FaqUnit[],
  query: string,
  { segment, limit = 2 }: UnitSearchOptions,
): RetrievedUnit[] {
  const pool = units.filter((unit) => unit.segment === segment);
  const docs = pool.map((unit) => {
    const weighted = new Map<string, number>();
    for (const [field, weight] of Object.entries(FIELD_WEIGHTS)) {
      const text =
        field === "question" ? unit.question : field === "section" ? unit.section : unit.answer;
      for (const term of terms(text)) weighted.set(term, (weighted.get(term) ?? 0) + weight);
    }
    const length = [...weighted.values()].reduce((sum, n) => sum + n, 0);
    return { unit, weighted, length };
  });
  const averageLength = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(docs.length, 1);
  const queryTerms = [...new Set(terms(query))];
  const inverse = (term: string) => {
    const containing = docs.filter((d) => d.weighted.has(term)).length;
    return Math.log(1 + (docs.length - containing + 0.5) / (containing + 0.5));
  };
  return docs
    .map((d) => ({
      unit: d.unit,
      score: queryTerms.reduce((sum, term) => {
        const tf = d.weighted.get(term) ?? 0;
        if (tf === 0) return sum;
        return (
          sum +
          (inverse(term) * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.length) / averageLength))
        );
      }, 0),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ unit }) => ({ id: unit.id, text: `${unit.question}\n${unit.answer}` }));
}
