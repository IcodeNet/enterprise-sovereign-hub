/**
 * pnpm eval:coverage [--set=tone] [--out=path.json]
 * Plays every question in the library (this repo's datasets, the library's
 * question sets, and any folders in EUNOMIA_EXTRA_QUESTION_DIRS) offline,
 * and prints, per set, how many turns were answered, not understood,
 * declined, blocked, handed to a person, waiting for consent or review, or
 * failed. It measures and never fails the build: there is no bar yet.
 */
import { writeFile } from "node:fs/promises";
import { loadQuestionLibrary, questionDirs } from "@eunomia/api/dev/question-library.js";
import { runCoverage, summariseCoverage } from "./question-coverage.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = arg("set");
const out = arg("out");

const library = await loadQuestionLibrary(questionDirs());
for (const folder of library.unreadable) console.error(`could not read ${folder}`);
const sets = library.sets.filter((set) => !only || set.source.includes(only));
const results = await runCoverage(sets);
const summary = summariseCoverage(results);

const pct = (n: number, of: number) => (of === 0 ? "-" : `${Math.round((n / of) * 100)}%`);
console.log(
  [
    "set".padEnd(40),
    "turns",
    "answered",
    "not understood",
    "declined",
    "blocked",
    "to a person",
    "consent/review",
    "failed",
  ].join("  "),
);
for (const row of summary) {
  const k = row.kinds;
  console.log(
    [
      row.source.padEnd(40),
      String(row.turns).padStart(5),
      pct(k.answered, row.turns).padStart(8),
      pct(k.not_understood, row.turns).padStart(14),
      pct(k.declined, row.turns).padStart(8),
      pct(k.blocked, row.turns).padStart(7),
      pct(k.handed_to_person, row.turns).padStart(11),
      pct(k.waits_for_consent_or_review, row.turns).padStart(14),
      pct(k.failed, row.turns).padStart(6),
    ].join("  "),
  );
}
if (out) {
  await writeFile(out, `${JSON.stringify({ summary, results }, null, 2)}\n`, "utf8");
  console.log(`\nper-turn results written to ${out}`);
}
