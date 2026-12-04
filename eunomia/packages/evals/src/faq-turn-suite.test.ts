import assert from "node:assert/strict";
import test from "node:test";
import { loadFaqTurnRows, runFaqTurnSuite, summariseFaqTurns } from "./faq-turn-suite.js";

/**
 * 2026-11-06, before the corpus could be any installation's default FAQ.
 * First run through the real turn: the corpus passed 1 of 12 (the search
 * alone 11 of 12): only 4 questions reached the FAQ. After widening the
 * routing (a definition, taking money out, when a term ends, how long a
 * process takes, contacting support) and reading "the same working day" as
 * a duration: every personal FAQ question passes from the corpus, the three
 * a lookup answers better are answered by it, and the built-in passages
 * answer none (they hold none of the client's answers). Business rows wait
 * for a business customer at sign-in.
 */
test("through the real turn, the installation's corpus answers every personal FAQ question; the built-in passages none", async () => {
  const rows = await loadFaqTurnRows();
  const corpus = summariseFaqTurns(await runFaqTurnSuite(rows, "corpus"));
  assert.deepEqual(
    [corpus.faqPassed, corpus.faqRows, corpus.lookupPassed, corpus.business],
    [corpus.faqRows, 5, 3, 4],
  );
  const builtin = summariseFaqTurns(await runFaqTurnSuite(rows, "builtin"));
  assert.equal(builtin.faqPassed, 0);
});

/**
 * 2026-11-13, pilot list item 4: a council's own FAQ through the real turn,
 * as that installation, in a resident's own words rather than the corpus
 * headings, so the search is tested, not echoed. First run: 7 of 9. The two
 * failures are pinned here as they are; the corpus was not reworded to pass:
 * - "I live on my own, can I pay less council tax?" shows the paying and
 *   missed-payment passages: the word search shares no word with "single
 *   person discount" (needs meaning-based search, owner decision pending);
 * - "Which day are my bins collected?" shows the right passage but is
 *   partially answered, correctly: the day needs a bin-day-by-address tool.
 */
test("a council's corpus through the real turn: 7 of 9, the two misses known; no savings passage ever answers", async () => {
  const target = { client: "brookfield", installation: "brookfield" };
  const rows = await loadFaqTurnRows(target);
  const corpus = await runFaqTurnSuite(rows, "corpus", target);
  assert.equal(summariseFaqTurns(corpus).faqRows, 9);
  assert.deepEqual(
    corpus.filter((r) => !r.passed).map((r) => [r.id, r.required, r.partial]),
    [
      ["brookfield-faq-council-tax-discount", false, false],
      ["brookfield-faq-bins-day", true, true],
    ],
  );
  const builtin = summariseFaqTurns(await runFaqTurnSuite(rows, "builtin", target));
  assert.equal(builtin.faqPassed, 0);
});
