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
import { buildBaselineReport, serializeReport } from "../verify/verifier-baseline.js";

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
    console.error(`baseline report differs from ${BASELINE_REPORT_PATH}; regenerate it`);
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
