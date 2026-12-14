/**
 * Writes the verifier baseline report (E05, issue #6) to
 * docs/industrialisation/evidence/e05-verifier-baseline.json, or with
 * `--check` compares today's report with the committed one and exits 1 when
 * they differ. Offline: no model, no network, no secrets.
 *
 *   pnpm --filter @eunomia/api verifier:baseline           # write
 *   pnpm --filter @eunomia/api verifier:baseline --check   # compare only
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  buildBaselineReport,
  REGENERATE_COMMAND,
  serializeReport,
} from "../verify/verifier-baseline.js";

export const BASELINE_REPORT_PATH = fileURLToPath(
  new URL(
    "../../../../docs/industrialisation/evidence/e05-verifier-baseline.json",
    import.meta.url,
  ),
);

const report = await buildBaselineReport();
const text = serializeReport(report);
if (process.argv.includes("--check")) {
  const committed = await readFile(BASELINE_REPORT_PATH, "utf8").catch(() => "");
  if (committed !== text) {
    console.error(
      [
        `The answer-check baseline report is out of date: today's checks give a different report from the committed ${BASELINE_REPORT_PATH}.`,
        "To fix it, from eunomia/:",
        `  1. Regenerate the report: ${REGENERATE_COMMAND}`,
        "  2. Review the changed verdicts in the diff of that file (git diff on it): each moved verdict must be one you meant to change.",
        "  3. If a check changed (a pattern, a category, the order the checks run in, a check added or removed, or the evidence a check is given),",
        "     raise VERIFIER_SET_VERSION in apps/api/src/verify/verifier-set.ts in the same change, regenerate the report again, then accept the",
        "     new fingerprint (EUNOMIA_ACCEPT_CONFIG_DRIFT=1 pnpm eval:preflight) and regenerate the gate manifest (pnpm eval:manifest).",
        "     A change to comments or tests alone needs no new version.",
        "  4. Commit the report (and those files, if you raised the version).",
        "See docs/industrialisation/15-e05-verifier-baseline.md, sections 3 and 6.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.log(`baseline report matches (verifier set ${report.verifierSetVersion})`);
} else {
  await writeFile(BASELINE_REPORT_PATH, text);
  console.log(`wrote ${BASELINE_REPORT_PATH}`);
}
const { cases, passed, refused, knownFailures, unexpected } = report.totals;
console.log(
  `${cases} cases: ${passed} passed, ${refused} refused, ${knownFailures} known failures, ${unexpected} unexpected`,
);
if (unexpected > 0) process.exit(1);
