import assert from "node:assert/strict";
import test from "node:test";
import type { ScoredSet } from "../scoring/scored-sets.js";
import type { Experiment, Run } from "./experiments.js";
import { datasetName, experimentSpans, mirrorPlan, sendMirror } from "./langfuse-mirror.js";

const experiment: Experiment = {
  id: "2026-11-23-record-phrases",
  name: "Record phrases",
  testing: "the phrase fix",
  installation: "brookfield",
  createdAt: "2026-11-23T10:00:00.000Z",
  createdBy: "ana",
};

const set: ScoredSet = {
  file: "record-turns.jsonl",
  scorer: "record-turns",
  scorerVersion: "record-turns@1",
  datasetVersion: "abc123abc123",
  rows: [
    {
      id: "dev-1",
      input: { question: "What's my balance?", customer: "customer-001" },
      expected_output: { recordTool: "getCouncilTaxBalance" },
      metadata: { status: "active", kind: "record", split: "dev" },
      split: "dev",
    },
    {
      id: "held-1",
      input: { question: "SECRET held-out wording", customer: "customer-001" },
      expected_output: { recordTool: "getCouncilTaxBalance" },
      metadata: { status: "active", kind: "record", split: "held-out" },
      split: "held-out",
    },
  ],
};

const run = (runId: string, guard?: "regression"): Run => ({
  runId,
  experimentId: experiment.id,
  startedAt: "2026-11-23T10:01:00.000Z",
  versions: {
    composePrompt: "c",
    classifyPrompt: "k",
    data: "d",
    verifierSet: "1",
    release: "dev",
  },
  code: { commit: "abc", uncommitted: false },
  turns: [
    {
      traceId: "turn-trace-1",
      question: "What's my balance?",
      reply: "You have £842.50 left.",
      intent: "record",
      toolCalled: "getCouncilTaxBalance",
      card: null,
      at: "2026-11-23T10:01:00.000Z",
      context: null,
      turnIndex: 0,
      set: "record-turns.jsonl",
      scenarioId: "dev-1",
    },
  ],
  scored: [
    {
      file: "record-turns.jsonl",
      scorer: "record-turns",
      scorerVersion: "record-turns@1",
      datasetVersion: "abc123abc123",
      playedAt: "2026-11-23T10:01:00.000Z",
      rows: [
        { id: "dev-1", split: "dev", passed: true },
        { id: "held-1", split: "held-out", passed: false },
      ],
      signInRefused: [],
      ...(guard ? { guard } : {}),
    },
  ],
});

test("held-out rows are counted in the experiment's metadata, never sent as items or turns", () => {
  const plan = mirrorPlan(experiment, [run("run-1")], [set], "brookfield");
  assert.deepEqual(
    plan.datasets.map((d) => [d.name, d.items.map((i) => i.id)]),
    [["brookfield/record-turns", ["dev-1"]]],
  );
  assert.deepEqual(
    plan.experiments[0]!.items.map((i) => [i.rowId, i.passed, i.reply, i.sourceTraceId]),
    [["dev-1", true, "You have £842.50 left.", "turn-trace-1"]],
  );
  assert.deepEqual(plan.experiments[0]!.metadata.heldOut, { rows: 1, passed: 0 });
  assert.doesNotMatch(JSON.stringify(plan), /SECRET held-out wording|held-1/);
});

test("ids are fixed, so mirroring again changes nothing; a guard play is its own experiment", () => {
  const first = mirrorPlan(experiment, [run("run-1")], [set], "brookfield");
  const again = mirrorPlan(experiment, [run("run-1")], [set], "brookfield");
  assert.deepEqual(first, again);
  const item = first.experiments[0]!.items[0]!;
  assert.match(item.traceId, /^[0-9a-f]{32}$/);
  assert.match(item.spanId, /^[0-9a-f]{16}$/);
  const guard = mirrorPlan(experiment, [run("run-1", "regression")], [set], "brookfield");
  assert.notEqual(guard.experiments[0]!.id, first.experiments[0]!.id);
  assert.match(guard.experiments[0]!.name, /\(guard: regression\)$/);
  assert.equal(datasetName("brookfield", "guard-turns.jsonl"), "brookfield/guard-turns");
});

test("each item's span carries Langfuse's experiment attributes, named as the installed SDK names them", () => {
  const plan = mirrorPlan(experiment, [run("run-1")], [set], "brookfield");
  const span = experimentSpans(plan.experiments[0]!, "dataset-id-1").resourceSpans[0]!
    .scopeSpans[0]!.spans[0]!;
  const attrs = Object.fromEntries(span.attributes.map((a) => [a.key, a.value.stringValue]));
  assert.equal(attrs["langfuse.experiment.id"], plan.experiments[0]!.id);
  assert.equal(attrs["langfuse.experiment.dataset.id"], "dataset-id-1");
  assert.equal(attrs["langfuse.experiment.item.id"], "dev-1");
  assert.equal(attrs["langfuse.experiment.item.root_observation_id"], span.spanId);
});

test("the mirror finds or makes the dataset, writes items, spans and pass scores, and stops on a refusal", async () => {
  const plan = mirrorPlan(experiment, [run("run-1")], [set], "brookfield");
  const calls: string[] = [];
  const fake = (refuse?: string) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url).replace("http://lf", "");
      calls.push(`${init?.method} ${path}`);
      if (refuse && path.startsWith(refuse)) return new Response("{}", { status: 400 });
      if (init?.method === "GET") return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({ id: "ds-1" }), { status: 200 });
    }) as typeof fetch;
  const sent = await sendMirror(
    plan,
    { host: "http://lf", publicKey: "p", secretKey: "s" },
    fake(),
  );
  assert.deepEqual(sent, { datasets: 1, items: 1, experiments: 1, scores: 1 });
  assert.deepEqual(calls, [
    "GET /api/public/v2/datasets/brookfield%2Frecord-turns",
    "POST /api/public/v2/datasets",
    "POST /api/public/dataset-items",
    "POST /api/public/otel/v1/traces",
    "POST /api/public/scores",
  ]);
  await assert.rejects(
    sendMirror(
      plan,
      { host: "http://lf", publicKey: "p", secretKey: "s" },
      fake("/api/public/otel"),
    ),
    /HTTP 400/,
  );
});
