/**
 * Today's FAQ search, run over parsed units, as the red baseline for the
 * retrieval scorer (FAQ plan part 5): the same algorithm as the tools
 * package's searchFaq (keyword overlap on words longer than three letters,
 * best first, top two), on the question and answer only, with no customer-
 * type filter and no links. Part 6 replaces it; this stays to measure against.
 */
import type { FaqUnit } from "./parse.js";
import type { RetrievedUnit } from "./retrieval-score.js";

export function baselineSearch(units: FaqUnit[], query: string, limit = 2): RetrievedUnit[] {
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3);
  return units
    .map((unit) => {
      const haystack = `${unit.question} ${unit.answer}`.toLowerCase();
      return { unit, score: words.filter((w) => haystack.includes(w)).length };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ unit }) => ({ id: unit.id, text: `${unit.question}\n${unit.answer}` }));
}
