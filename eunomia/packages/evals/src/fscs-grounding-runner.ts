/**
 * FSCS grounding eval: does the live composer quote only figures from the
 * tool evidence, and follow the tool's protection limit when it changes?
 *
 * Born from a real failure (2026-11-01): a live model told a customer the FSCS
 * limit was £85,000 (actual £120,000) because the coverage evidence held no
 * limit. Runs against a local Ollama model by default (the plan's local-first
 * ladder); set EUNOMIA_EVAL_MODEL / EUNOMIA_EVAL_BASE_URL to point elsewhere.
 *
 * Pass several models to compare them with everything else held fixed; the
 * run record (model digests, dataset hash, git commit) is saved under
 * data/model-comparisons/ so later runs can be compared like for like.
 *
 * Each model's run is also written as an eval-report/v1 file under
 * data/eval-report-artifacts-fscs/<run>/ for eval-dashboards; `--gate` runs
 * `eval-dashboards check` on that run and exits with its verdict.
 *
 * `--withhold="FSCS limit,Joint account,At"` removes evidence
 * rows whose label starts with those words before the model sees them. That
 * recreates the pre-fix evidence on purpose: with `--gate`, the run passes only
 * if the gate BLOCKS it, proving the eval and gate can still see the failure.
 *
 * Usage: pnpm --filter @eunomia/evals eval:fscs-grounding [--trials=3]
 *          [--models=qwen3.5:latest,mistral:latest] [--gate] [--withhold=...]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runAgent } from "@eunomia/api/agent/eunomia-agent.js";
import {
  buildSystemPrompt,
  createOpenAIComposer,
  type HistoryMessage,
} from "@eunomia/api/agent/online-composer.js";
import { writeEvalReportArtifact } from "@icodenet/eval-dashboards";
import { customerIdForDemoToken } from "@eunomia/api/auth/demo-tokens.js";
import { mockStore } from "@eunomia/tools";
import { configFingerprint } from "./preflight-environment.js";
import { checkEveryModel, modelReportDir } from "./fscs-gate.js";
import { buildFscsReport, type FscsReportRow } from "./fscs-report.js";
import { gradeGrounding, type RequiredAttribution } from "./grounding-grader.js";
import { runWithOneRetry } from "./trial-retry.js";
import {
  missingModels,
  parseModelList,
  readOllamaDigests,
  renderComparison,
  summariseComparison,
  type TrialOutcome,
} from "./model-comparison.js";

interface FscsRow {
  id: string;
  input: {
    question: string;
    token: string;
    intent: "coverage";
    history: HistoryMessage[];
    limitOverrideMinorUnits?: number;
  };
  expected_output: {
    requireLimitFromTool: boolean;
    requiredAttributions?: RequiredAttribution[];
    /** Extra figures the reply must quote, in pence (e.g. the previous limit for a past-tense question). */
    requiredMinorUnits?: number[];
    requiredPhrases?: Array<string | string[]>;
    /** Figures the reply must not quote, in pence (e.g. a joint customer's share given as their total). */
    forbiddenMinorUnits?: number[];
    /** True when an old figure is the right answer (the customer asked about the past). */
    allowStale?: boolean;
  };
  metadata: FscsReportRow["metadata"];
}

/** The pre-December-2025 FSCS limits a model may still remember: £85,000 and £170,000 joint. */
const STALE_LIMITS_MINOR_UNITS = [8_500_000, 17_000_000];
const DATASET = resolve(import.meta.dirname, "../data/datasets/fscs-grounding.jsonl");
const RECORDS_DIR = resolve(import.meta.dirname, "../data/model-comparisons");
const REPORTS_DIR = resolve(import.meta.dirname, "../data/eval-report-artifacts-fscs");
/** Per-reply limit for local models; override to test the retry path or a slower machine. */
const LOCAL_TIMEOUT_MS = Number(process.env.EUNOMIA_EVAL_TIMEOUT_MS ?? 120_000);

const argValue = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const models = parseModelList(
  argValue("models") ?? process.env.EUNOMIA_EVAL_MODELS,
  process.env.EUNOMIA_EVAL_MODEL ?? "qwen3.5:latest",
);
const baseUrl = process.env.EUNOMIA_EVAL_BASE_URL ?? "http://localhost:11434/v1";
const trials = Number(argValue("trials") ?? 3);
const gate = process.argv.includes("--gate");
const withheld = (argValue("withhold") ?? "")
  .split(",")
  .map((label) => label.trim())
  .filter((label) => label !== "");

/**
 * Local-model adapter for the real composer. Ollama's qwen3.5 "thinks" by
 * default, which took over 2 minutes per reply; `reasoning_effort: "none"`
 * turns that off (measured at under a second). The composer's 12 s timeout is
 * sized for hosted models, so this adapter swaps in a longer local one.
 */
function localComposer(model: string) {
  const localFetch: typeof fetch = (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return fetch(url, {
      ...init,
      body: JSON.stringify({ ...body, model, reasoning_effort: "none" }),
      signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
    });
  };
  return createOpenAIComposer(
    { OPENAI_API_KEY: "ollama", EUNOMIA_OPENAI_BASE_URL: baseUrl },
    localFetch,
  );
}

/** Moves the tool's limit for one case, then puts the real rule back. */
async function withLimit<T>(limitMinorUnits: number | undefined, run: () => Promise<T>) {
  if (limitMinorUnits === undefined) return run();
  const original = mockStore.currentProtectionRule;
  const rule = { ...original(), limitMinorUnits };
  mockStore.currentProtectionRule = () => rule;
  try {
    return await run();
  } finally {
    mockStore.currentProtectionRule = original;
  }
}

/** Removes evidence rows whose label starts with a withheld label; the model and grader both see the rest. */
function withholdEvidence(result: Awaited<ReturnType<typeof runAgent>>) {
  if (withheld.length === 0 || !result.toolResult) return result;
  const rows = result.toolResult.rows.filter(
    (row) => !withheld.some((label) => row.label.startsWith(label)),
  );
  return { ...result, toolResult: { ...result.toolResult, rows } };
}

async function runCase(row: FscsRow, model: string, compose: ReturnType<typeof localComposer>) {
  return withLimit(row.input.limitOverrideMinorUnits, async () => {
    const customerId = customerIdForDemoToken(row.input.token);
    if (!customerId) throw new Error(`unknown demo token ${row.input.token}`);
    const result = withholdEvidence(
      await runAgent(
        row.input.question,
        { customerId },
        { intent: row.input.intent, classifier: "eval-fixed" },
      ),
    );
    const reply = await compose({
      model,
      message: row.input.question,
      history: row.input.history,
      result,
    });
    const limit = mockStore.currentProtectionRule().limitMinorUnits;
    const grade = gradeGrounding({
      reply,
      evidenceValues: result.toolResult?.rows.map((r) => r.value) ?? [],
      requiredMinorUnits: [
        ...(row.expected_output.requireLimitFromTool ? [limit] : []),
        ...(row.expected_output.requiredMinorUnits ?? []),
      ],
      requiredPhrases: row.expected_output.requiredPhrases,
      forbiddenMinorUnits: row.expected_output.forbiddenMinorUnits,
      staleMinorUnits: row.expected_output.allowStale ? [] : STALE_LIMITS_MINOR_UNITS,
      requiredAttributions: row.expected_output.requiredAttributions,
    });
    return { reply, ...grade };
  });
}

/**
 * The plan's runner rule: check the service before running any case, and stop
 * with one message that names the fix, not a list of per-case errors.
 */
async function preflight(): Promise<Record<string, string>> {
  const digests = await readOllamaDigests(baseUrl).catch(() => {
    console.error(
      `Ollama is not reachable at ${baseUrl}. Start it with \`ollama serve\` (or the app).`,
    );
    process.exit(2);
  });
  const missing = missingModels(models, digests);
  if (missing.length > 0) {
    console.error(
      `Not pulled yet: ${missing.join(", ")}. Run: ${missing.map((m) => `ollama pull ${m}`).join(" && ")}`,
    );
    process.exit(2);
  }
  return digests;
}

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();

/** "-dirty" marks a run on uncommitted code, which no later run can reproduce exactly. */
function gitCommit(): string {
  return `${git(["rev-parse", "--short", "HEAD"])}${git(["status", "--porcelain"]) === "" ? "" : "-dirty"}`;
}

const datasetText = await readFile(DATASET, "utf8");
/** `--cases=a,b` runs only those rows, e.g. the new cases of a red run; the gate scripts run them all. */
const onlyCases = (argValue("cases") ?? "").split(",").filter((id) => id !== "");
const rows = datasetText
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line) as FscsRow)
  // Roadmap 8: draft and retired rows stay in the file but never run.
  .filter((row) => (row.metadata as { status?: string }).status === "active")
  .filter((row) => onlyCases.length === 0 || onlyCases.includes(row.id));
const digests = await preflight();
const startedAt = new Date().toISOString();

const outcomes: TrialOutcome[] = [];
for (const model of models) {
  const compose = localComposer(model);
  console.log(
    `\nFSCS grounding eval · model ${model} (${digests[model]}) · ${rows.length} cases × ${trials} trials\n`,
  );
  if (withheld.length > 0) console.log(`Withheld evidence: ${withheld.join(", ")}\n`);
  for (const row of rows) {
    for (let trial = 1; trial <= trials; trial += 1) {
      const attempt = await runWithOneRetry(() => runCase(row, model, compose));
      const outcome = attempt.ok
        ? attempt.value
        : {
            reply: "",
            passed: false,
            category: attempt.infra ? "infra_error" : "run_error",
            reason: `${attempt.infra ? `infra error after ${attempt.attempts} attempts` : "run error"}: ${
              attempt.error instanceof Error ? attempt.error.message : String(attempt.error)
            }`,
          };
      outcomes.push({ model, caseId: row.id, trial, ...outcome });
      const mark = outcome.passed ? "PASS" : "FAIL";
      console.log(`${mark}  ${row.id} #${trial}  ${outcome.category}  ${outcome.reason}`);
      console.log(`      "${outcome.reply.replace(/\s+/g, " ").slice(0, 160)}"`);
    }
  }
}

const summary = summariseComparison(
  models,
  rows.map((row) => row.id),
  outcomes,
);
console.log(`\n${renderComparison(summary)}\n`);
for (const m of summary.models) console.log(`${m.model}: ${JSON.stringify(m.categories)}`);

const sha12 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const commit = gitCommit();
const datasetSha256 = sha12(datasetText);
/** The prompt template with no evidence, so the hash changes only when the instructions do. */
const promptSha256 = sha12(
  buildSystemPrompt({ intent: "coverage", toolCalled: null, toolResult: null } as Parameters<
    typeof buildSystemPrompt
  >[0]),
);

/**
 * Versions on every run (roadmap 6): the tool contract (the file that
 * defines every tool's input and output schemas, so any contract change
 * shows) and the instance configuration (the fingerprint the preflight
 * checks: prompt versions, data version, classifier settings, models).
 */
const toolContractSha256 = sha12(
  await readFile(new URL("../../tools/src/eunomia-tools.ts", import.meta.url), "utf8"),
);
const instanceConfig = configFingerprint(process.env);

const record = {
  suite: "fscs-grounding",
  startedAt,
  gitCommit: commit,
  datasetSha256,
  promptSha256,
  toolContractSha256,
  instanceConfig,
  withheld,
  trials,
  models: models.map((name) => ({ name, digest: digests[name] })),
  summary,
  outcomes,
};
await mkdir(RECORDS_DIR, { recursive: true });
const recordPath = resolve(RECORDS_DIR, `fscs-grounding-${startedAt.replace(/[:.]/g, "-")}.json`);
await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`\nRun record: ${recordPath}`);

const runDir = resolve(REPORTS_DIR, startedAt.replace(/[:.]/g, "-"));
for (const model of models) {
  const report = buildFscsReport({
    model,
    digest: digests[model] ?? "unknown",
    withheld,
    startedAt,
    gitCommit: commit,
    datasetSha256,
    promptSha256,
    trials,
    rows: rows.map((row) => ({ id: row.id, question: row.input.question, metadata: row.metadata })),
    outcomes: outcomes.filter((o) => o.model === model),
  });
  await writeEvalReportArtifact(resolve(modelReportDir(runDir, model), "report.json"), report, {
    generatedAt: startedAt,
  });
}
console.log(`Eval reports: ${runDir}`);

const allPassed = summary.models.every((m) => m.passed === m.total);
if (!gate) {
  process.exitCode = allPassed ? 0 : 1;
} else {
  const verdict = checkEveryModel(runDir, models, (dir) => {
    const check = spawnSync("eval-dashboards", ["check", `--input=${dir}`, "--zero-critical"], {
      encoding: "utf8",
    });
    return { blocked: check.status !== 0, output: (check.stdout + check.stderr).trim() };
  });
  for (const model of models) {
    const mark = verdict.blockedModels.includes(model) ? "BLOCKED" : "passed";
    console.log(`\n[${model}] gate ${mark}\n${verdict.outputs[model]}`);
  }
  const blocked = verdict.blocked;
  /** The red run only proves something if the gate caught the broken evidence for every model. */
  const allBlocked = verdict.blockedModels.length === models.length;
  const failed = outcomes.filter((o) => !o.passed);
  const infra = failed.filter((o) => o.category === "infra_error").length;
  console.log(
    `\nFailures: ${failed.length - infra} answer failures, ${infra} infra errors (timeouts or model server down).`,
  );
  if (withheld.length === 0) {
    console.log(blocked ? "\nGATE: BLOCKED" : "\nGATE: PASSED");
    process.exitCode = blocked ? 1 : 0;
  } else {
    /** The deliberate red run: success means the gate caught the broken evidence. */
    console.log(
      allBlocked
        ? "\nGATE CHECK OK: the run with withheld evidence was blocked for every model, as it must be."
        : `\nGATE IS BLIND: withheld evidence was NOT blocked for ${models.filter((m) => !verdict.blockedModels.includes(m)).join(", ")}. Fix the grader or gate.`,
    );
    process.exitCode = allBlocked ? 0 : 1;
  }
}
