/**
 * The Langfuse mirror of an experiment's scored runs (docs/scenario-player-loop.md,
 * step 12). The files in git stay the source of truth; the mirror lets
 * Langfuse's own datasets and experiments views compare the same runs.
 *
 * Checked against the local Langfuse 4.72.0 on 2026-11-23 (its served
 * OpenAPI spec and a probe, cleaned up after): datasets and dataset items
 * have write endpoints (`POST /api/public/v2/datasets`, `POST
 * /api/public/dataset-items`); dataset runs ("experiments") do NOT. An
 * experiment item is a trace whose span carries the `langfuse.experiment.*`
 * attributes (the names @langfuse/core uses; checked on 6.1.0, unchanged in 6.2.0), sent over
 * the OpenTelemetry endpoint (`POST /api/public/otel/v1/traces`, OTLP JSON);
 * Langfuse then lists it under `GET /api/public/experiments`.
 *
 * - Held-out rows are never mirrored as items or turns, so no words reach a
 *   place the person fixing can read; the run's held-out count and passes go
 *   in the experiment's metadata only.
 * - Mirroring again changes nothing new: items are written by row id, each
 *   experiment item's trace and span ids are derived from the experiment and
 *   row ids, and each pass score has a fixed id.
 * - A guard play is its own experiment, never mixed with a full play.
 */
import { createHash } from "node:crypto";
import type { Experiment, Run, ScoredSetResult } from "./experiments.js";
import type { ScoredSet } from "../scoring/scored-sets.js";

export interface MirrorItem {
  rowId: string;
  split: "dev" | "regression";
  traceId: string;
  spanId: string;
  question: string;
  reply: string;
  passed: boolean;
  problems: string[];
  /** The played turn's own trace, for finding it in Langfuse. */
  sourceTraceId: string | null;
}

export interface MirrorPlan {
  datasets: Array<{
    name: string;
    description: string;
    items: Array<{ id: string; input: unknown; expectedOutput: unknown; metadata: object }>;
  }>;
  experiments: Array<{
    id: string;
    name: string;
    dataset: string;
    startedAt: string;
    metadata: Record<string, unknown>;
    items: MirrorItem[];
  }>;
}

/** "brookfield" and "record-turns.jsonl" become "brookfield/record-turns". */
export const datasetName = (installation: string, file: string) =>
  `${installation}/${file.replace(/\.jsonl$/, "")}`;

const hex = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

const questionOf = (row: ScoredSet["rows"][number]) => {
  const input = row.input as { question?: string; message?: string };
  return input.question ?? input.message ?? "";
};

/** What would be sent for an experiment: pure, so it is tested without Langfuse. */
export function mirrorPlan(
  experiment: Experiment,
  runs: Run[],
  sets: ScoredSet[],
  installation: string,
): MirrorPlan {
  const played = new Set(runs.flatMap((run) => (run.scored ?? []).map((s) => s.file)));
  const datasets = sets
    .filter((set) => played.has(set.file))
    .map((set) => ({
      name: datasetName(installation, set.file),
      description: `Mirror of clients/${installation}/datasets/${set.file}: dev and regression rows only; held-out rows are never mirrored.`,
      items: set.rows
        .filter((row) => row.split !== "held-out")
        .map((row) => ({
          id: row.id,
          input: row.input,
          expectedOutput: row.expected_output,
          metadata: { split: row.split, scorer: set.scorer, datasetVersion: set.datasetVersion },
        })),
    }));
  const experiments = runs.flatMap((run) =>
    (run.scored ?? []).map((result: ScoredSetResult) => {
      const kind = result.guard ? `guard-${result.guard}` : "full";
      const id = `${experiment.id}--${run.runId}--${result.file.replace(/\.jsonl$/, "")}--${kind}`;
      const heldOut = result.rows.filter((r) => r.split === "held-out");
      const items: MirrorItem[] = result.rows
        .filter((r): r is typeof r & { split: "dev" | "regression" } => r.split !== "held-out")
        .map((r) => {
          const turn = run.turns.find((t) => t.set === result.file && t.scenarioId === r.id);
          const row = sets.find((s) => s.file === result.file)?.rows.find((x) => x.id === r.id);
          return {
            rowId: r.id,
            split: r.split,
            traceId: hex(`${id}#${r.id}`, 32),
            spanId: hex(`${id}#${r.id}#span`, 16),
            question: turn?.question ?? (row ? questionOf(row) : ""),
            reply: turn?.reply ?? "",
            passed: r.passed,
            problems: r.problems ?? [],
            sourceTraceId: turn?.traceId ?? null,
          };
        });
      return {
        id,
        name: `${experiment.name} / ${run.runId} / ${result.file}${result.guard ? ` (guard: ${result.guard})` : ""}`,
        dataset: datasetName(installation, result.file),
        startedAt: result.playedAt,
        metadata: {
          experiment: experiment.id,
          testing: experiment.testing,
          runId: run.runId,
          commit: run.code?.commit ?? null,
          uncommitted: run.code?.uncommitted ?? null,
          versions: run.versions,
          scorerVersion: result.scorerVersion,
          datasetVersion: result.datasetVersion,
          mode: result.mode ?? "offline",
          tries: result.tries ?? 1,
          guard: result.guard ?? null,
          // Counted, never listed: the person fixing must not tune on them.
          heldOut: { rows: heldOut.length, passed: heldOut.filter((r) => r.passed).length },
          unreachable: result.rows.filter((r) => r.unreachable).length,
        },
        items,
      };
    }),
  );
  return { datasets, experiments };
}

export interface MirrorConfig {
  host: string;
  publicKey: string;
  secretKey: string;
}

const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });

/** One experiment's items as OTLP JSON spans carrying Langfuse's experiment attributes. */
export function experimentSpans(experiment: MirrorPlan["experiments"][number], datasetId: string) {
  const start = BigInt(Date.parse(experiment.startedAt) || Date.now()) * 1_000_000n;
  return {
    resourceSpans: [
      {
        resource: { attributes: [attr("service.name", "eunomia-mirror")] },
        scopeSpans: [
          {
            scope: { name: "eunomia-mirror" },
            spans: experiment.items.map((item, index) => ({
              traceId: item.traceId,
              spanId: item.spanId,
              name: `scored row ${item.rowId}`,
              kind: 1,
              startTimeUnixNano: String(start + BigInt(index) * 1_000_000n),
              endTimeUnixNano: String(start + BigInt(index) * 1_000_000n + 1_000_000n),
              attributes: [
                attr("langfuse.trace.name", `scored row ${item.rowId}`),
                attr("langfuse.observation.input", JSON.stringify({ question: item.question })),
                attr("langfuse.observation.output", JSON.stringify({ reply: item.reply })),
                attr(
                  "langfuse.observation.metadata",
                  JSON.stringify({
                    split: item.split,
                    passed: item.passed,
                    problems: item.problems,
                    sourceTraceId: item.sourceTraceId,
                  }),
                ),
                attr("langfuse.experiment.id", experiment.id),
                attr("langfuse.experiment.name", experiment.name),
                attr("langfuse.experiment.metadata", JSON.stringify(experiment.metadata)),
                attr("langfuse.experiment.dataset.id", datasetId),
                attr("langfuse.experiment.item.id", item.rowId),
                attr("langfuse.experiment.item.root_observation_id", item.spanId),
              ],
            })),
          },
        ],
      },
    ],
  };
}

type Fetch = typeof fetch;

/** Sends a plan to Langfuse. Each call must succeed; the first that fails stops it with its status. */
export async function sendMirror(
  plan: MirrorPlan,
  config: MirrorConfig,
  fetchImpl: Fetch = fetch,
): Promise<{ datasets: number; items: number; experiments: number; scores: number }> {
  const authorization = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString("base64")}`;
  const call = async (method: string, path: string, body?: unknown, okMissing = false) => {
    const response = await fetchImpl(`${config.host.replace(/\/+$/, "")}${path}`, {
      method,
      headers: { authorization, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (okMissing && response.status === 404) return null;
    if (!response.ok) throw new Error(`Langfuse ${method} ${path}: HTTP ${response.status}`);
    return (await response.json()) as { id?: string };
  };
  const ids = new Map<string, string>();
  let items = 0;
  for (const dataset of plan.datasets) {
    const found =
      (await call(
        "GET",
        `/api/public/v2/datasets/${encodeURIComponent(dataset.name)}`,
        undefined,
        true,
      )) ??
      (await call("POST", "/api/public/v2/datasets", {
        name: dataset.name,
        description: dataset.description,
      }));
    if (!found?.id) throw new Error(`Langfuse gave no id for dataset ${dataset.name}`);
    ids.set(dataset.name, found.id);
    for (const item of dataset.items) {
      await call("POST", "/api/public/dataset-items", { datasetName: dataset.name, ...item });
      items += 1;
    }
  }
  let scores = 0;
  for (const experiment of plan.experiments) {
    if (experiment.items.length === 0) continue;
    await call(
      "POST",
      "/api/public/otel/v1/traces",
      experimentSpans(experiment, ids.get(experiment.dataset)!),
    );
    for (const item of experiment.items) {
      await call("POST", "/api/public/scores", {
        id: `mirror-pass-${item.traceId}`,
        traceId: item.traceId,
        name: "scored_pass",
        value: item.passed ? 1 : 0,
        dataType: "BOOLEAN",
        ...(item.problems.length ? { comment: item.problems.join("; ") } : {}),
      });
      scores += 1;
    }
  }
  return {
    datasets: plan.datasets.length,
    items,
    experiments: plan.experiments.filter((e) => e.items.length > 0).length,
    scores,
  };
}
