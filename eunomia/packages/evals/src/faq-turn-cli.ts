/**
 * pnpm eval:faq-turns [--installation=<id>] [--failures]
 * An installation's FAQ rows (default: Tidewell's) asked through the real turn, from each source (the
 * built-in passages and the installation's corpus): how many reach the
 * FAQ, show the passages they need and none they must not, and are not
 * partially answered. Lookup-better and business rows are reported apart.
 */
import {
  loadFaqTurnRows,
  runFaqTurnSuite,
  summariseFaqTurns,
  TIDEWELL,
  type FaqTurnTarget,
} from "./faq-turn-suite.js";

const named = process.argv.find((a) => a.startsWith("--installation="))?.split("=")[1];
const target: FaqTurnTarget = named ? { client: named, installation: named } : TIDEWELL;
const rows = await loadFaqTurnRows(target);
for (const source of ["builtin", "corpus"] as const) {
  const results = await runFaqTurnSuite(rows, source, target);
  const s = summariseFaqTurns(results);
  console.log(
    `${source.padEnd(8)} FAQ answered ${s.faqPassed}/${s.faqRows}  lookups ${s.lookupPassed}/${s.rows - s.faqRows - s.business}  ` +
      `business rows waiting for a business sign-in ${s.business}`,
  );
  if (process.argv.includes("--failures")) {
    for (const r of results.filter((x) => x.group !== "business" && !x.passed)) {
      console.log(
        `  ${r.id} routed=${r.routed} required=${r.required} forbidden=${r.forbidden} partial=${r.partial}: ${r.shown.join(" | ")}`,
      );
    }
  }
}
