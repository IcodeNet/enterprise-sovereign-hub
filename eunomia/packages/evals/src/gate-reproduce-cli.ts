/**
 * `pnpm eval:reproduce`: runs the offline gate twice, each time from a clean
 * state, and shows that the two reports are the same (see gate-reproduce.ts
 * for what is set aside: times and the run's own folder).
 *
 * A clean state means:
 * - every file the gate writes and later reads back (run log, online events,
 *   release decisions, review queue, reviewer decisions, policy audit,
 *   automation decisions, dashboard artefacts) goes to a new, empty folder,
 *   so one run cannot see another's history;
 * - every EUNOMIA_, LANGFUSE_, OPENAI_ and AZURE_OPENAI_ variable is removed
 *   from the environment, so the pinned settings in the gate manifest apply
 *   and no model or network service is reachable.
 *
 * Before running, it refuses (exit 1, naming the file) while a file the gate
 * must not find exists, for example a stray packages/evals/data/maintenance.json
 * (the expected-absent list in gate-expected-absent.ts): the gate would read
 * it, so the two runs would not be from the pinned inputs.
 *
 * `--write` also records the result in
 * docs/industrialisation/evidence/e07-gate-reproducibility.json.
 * Exits 1 if the runs differ or a run fails.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  normaliseGateReport,
  reportDifferences,
  reportSha256,
  reproduceRefusal,
} from "./gate-reproduce.js";

const PACKAGE_DIR = resolve(import.meta.dirname, "..");
const EVIDENCE_PATH = "docs/industrialisation/evidence/e07-gate-reproducibility.json";
const RUNS = 2;

function cleanEnvironment(runDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(EUNOMIA|LANGFUSE|OPENAI|AZURE_OPENAI)_/.test(key)) env[key] = value;
  }
  return {
    ...env,
    EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR: join(runDir, "eval-report-artifacts"),
    EUNOMIA_EVAL_RUN_LOG_PATH: join(runDir, "eval-run-log.jsonl"),
    EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH: join(runDir, "online-automation-decisions.jsonl"),
    EUNOMIA_ONLINE_EVAL_EVENTS_PATH: join(runDir, "online-eval-events.jsonl"),
    EUNOMIA_POLICY_AUDIT_PATH: join(runDir, "policy-audit.jsonl"),
    EUNOMIA_RELEASE_DECISIONS_PATH: join(runDir, "release-decisions.jsonl"),
    EUNOMIA_REVIEW_QUEUE_PATH: join(runDir, "review-queue.jsonl"),
    EUNOMIA_REVIEWER_DECISIONS_PATH: join(runDir, "reviewer-decisions.jsonl"),
  };
}

function runGateOnce(): { exitCode: number; normalised: unknown } {
  const runDir = mkdtempSync(join(tmpdir(), "eunomia-gate-run-"));
  try {
    // The same command `pnpm eval:gate` runs, started directly so the environment is exactly ours.
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        "../../scripts/legacy-env-guard-preload.mjs",
        "src/full-gate-runner.ts",
      ],
      { cwd: PACKAGE_DIR, env: cleanEnvironment(runDir), encoding: "utf8", maxBuffer: 64 << 20 },
    );
    if (result.error) throw result.error;
    let report: unknown;
    try {
      report = JSON.parse(result.stdout);
    } catch {
      throw new Error(`the gate printed no JSON report (exit ${result.status}):\n${result.stderr}`);
    }
    return { exitCode: result.status ?? 1, normalised: normaliseGateReport(report, runDir) };
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}

const stray = reproduceRefusal(resolve(PACKAGE_DIR, "../.."));
if (stray.length > 0) {
  console.error("gate reproduce refused: the runs would not be from the pinned inputs.");
  for (const line of stray) console.error(line);
  process.exit(1);
}

const runs = Array.from({ length: RUNS }, () => runGateOnce());
const hashes = runs.map((run) => reportSha256(run.normalised));
const differences = reportDifferences(runs[0]?.normalised, runs[1]?.normalised);
const identical =
  differences.length === 0 && runs.every((run) => run.exitCode === runs[0]?.exitCode);
const first = runs[0]?.normalised as { gatePassed?: boolean } | undefined;

const result = {
  report: "eunomia-offline-gate-reproducibility",
  command: "pnpm eval:reproduce",
  runs: RUNS,
  cleanState:
    "each run writes to its own new empty folder and runs with no EUNOMIA_, LANGFUSE_, OPENAI_ or AZURE_OPENAI_ variables set",
  setAside: [
    "times (ISO 8601 timestamps, and the run ids and artefact file names built from them)",
    "the run's own output folder in file paths",
  ],
  identical,
  gatePassed: first?.gatePassed ?? null,
  exitCodes: runs.map((run) => run.exitCode),
  normalisedReportSha256: hashes,
  differences,
};

if (process.argv.includes("--write")) {
  writeFileSync(
    resolve(PACKAGE_DIR, "../..", EVIDENCE_PATH),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
  );
}
console.log(JSON.stringify(result, null, 2));
if (!identical || runs.some((run) => run.exitCode !== 0)) process.exit(1);
