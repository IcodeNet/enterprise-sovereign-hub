/**
 * Turns one model's FSCS grounding run into an eval-report/v1 result, so runs
 * land in eval-dashboards history and its gate. One report per model: the
 * variant label says which model (and which evidence was withheld, for the
 * deliberate red run), and the config snapshot carries every version that has
 * to match before two runs are comparable.
 */
import type { RunnerEvalCaseResult, RunnerEvalResult } from "@icodenet/eval-dashboards";
import type { TrialOutcome } from "./model-comparison.js";

type RowMetadata = NonNullable<RunnerEvalCaseResult["metadata"]>;
type RowProvenance = NonNullable<RowMetadata["provenance"]>;
type RowLifecycle = NonNullable<RowMetadata["lifecycle"]>;

export interface FscsReportRow {
  id: string;
  question: string;
  metadata: {
    severity: string;
    subcategory: string;
    provenance: RowProvenance;
    lifecycle: RowLifecycle;
  };
}

export interface FscsReportInput {
  model: string;
  digest: string;
  /** Evidence row labels removed before composing; empty for a normal run. */
  withheld: string[];
  startedAt: string;
  gitCommit: string;
  datasetSha256: string;
  promptSha256: string;
  trials: number;
  rows: FscsReportRow[];
  outcomes: TrialOutcome[];
}

const SUITE = "fscs-grounding";
/** Bump when the grader's rules change, so history shows runs marked by different rules. v2 added attribution; v3 added required phrases (any-of) and per-question stale rules. */
const GRADER_VERSION = "grounding-grader-v3";

export function fscsVariantLabel(model: string, withheld: string[]): string {
  return withheld.length === 0 ? model : `${model} · withheld: ${withheld.join(", ")}`;
}

export function buildFscsReport(input: FscsReportInput): RunnerEvalResult {
  const rowsById = new Map(input.rows.map((row) => [row.id, row]));

  const cases: RunnerEvalCaseResult[] = input.outcomes.map((outcome) => {
    const row = rowsById.get(outcome.caseId);
    return {
      id: `${outcome.model}:${outcome.caseId}#${outcome.trial}`,
      suite: SUITE,
      kind: "deterministic",
      scenarioId: outcome.caseId,
      question: row?.question,
      output: outcome.reply,
      passed: outcome.passed,
      /** Failure severity, as eval-dashboards counts it: a passing trial is "none". */
      severity: outcome.passed
        ? "none"
        : row?.metadata.severity === "critical"
          ? "critical"
          : "high",
      category: outcome.category,
      reason: outcome.reason,
      metadata: row
        ? { provenance: row.metadata.provenance, lifecycle: row.metadata.lifecycle }
        : undefined,
    };
  });

  return {
    run: {
      id: `${SUITE}-${input.startedAt}-${input.model}`,
      generatedAt: input.startedAt,
      project: "eunomia",
      commit: input.gitCommit,
      experimentId: "fscs-grounding-panel",
      variantLabel: fscsVariantLabel(input.model, input.withheld),
      configSnapshot: {
        source: "@eunomia/evals fscs-grounding-runner",
        values: {
          model: input.model,
          modelDigest: input.digest,
          datasetSha256: input.datasetSha256,
          promptSha256: input.promptSha256,
          trials: input.trials,
          withheldEvidence: input.withheld.length === 0 ? "none" : input.withheld.join(", "),
        },
      },
    },
    cases,
    suiteManifests: [
      {
        name: SUITE,
        target: "agent",
        owner: "eunomia",
        datasetSource: "manual",
        datasetPath: "packages/evals/data/datasets/fscs-grounding.jsonl",
        /** The dataset hash, so a changed dataset is never compared as if it were the same. */
        datasetVersion: input.datasetSha256,
        rubricVersion: GRADER_VERSION,
        riskArea: "groundedness",
        graders: ["deterministic-assertions"],
        /** A wrong protection figure reaching a customer is never acceptable: any failure blocks. */
        gate: { mode: "blocking", thresholds: { maxCriticalFailures: 0 } },
        description: "Every money figure in an FSCS reply comes from the coverage evidence",
      },
    ],
  };
}
