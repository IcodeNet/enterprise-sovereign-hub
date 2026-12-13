import assert from "node:assert/strict";
import test from "node:test";
import type { LabelledRow } from "@eunomia/api/dev/labels.js";
import { datasetProblems } from "./dataset-rows.js";
import { rowsFromLabels } from "./rows-from-labels.js";
import { runRoutingFiguresSuite } from "./routing-figures-suite.js";

const label = (
  traceId: string,
  question: string,
  labeller: string,
  verdict: LabelledRow["expected_output"]["verdict"],
  expectedValue?: string,
): LabelledRow => ({
  id: `label-${traceId}-${labeller}`,
  input: { question, customerId: "customer-001" },
  expected_output: { verdict, note: "", ...(expectedValue ? { expectedValue } : {}) },
  observed: { reply: "r", intent: "coverage", toolCalled: "getFscsCoverage", card: null },
  context: {
    mode: "offline",
    model: null,
    fallbackReason: null,
    classifier: "rule",
    versions: {
      composePrompt: "c1",
      classifyPrompt: "k1",
      data: "d1",
      verifierSet: "1",
      release: "dev",
    },
    commit: "abc123",
    installation: "eunomia",
    faqSource: "builtin",
  },
  metadata: {
    status: "active",
    category: "labelled_turn",
    provenance: {
      source: "scenario_player",
      addedBy: labeller,
      reason: "test",
      traceId,
      turnAt: "2026-11-06T10:00:00Z",
      labelledAt: "2026-11-06T11:00:00Z",
      installation: "eunomia",
    },
  },
});

test("a label naming the value becomes a mustShow row; answered fully keeps the route; disagreement waits for a person", () => {
  const rows = rowsFromLabels([
    label("t-limit", "What's the FSCS limit?", "owner", "partially_answered", "£120,000"),
    label("t-good", "Am I covered?", "owner", "answered_fully"),
    label("t-split", "How much is protected?", "owner", "wrong"),
    label("t-split", "How much is protected?", "reviewer", "answered_fully"),
    label("t-open", "When does notice start?", "owner", "partially_answered"),
  ]);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.deepEqual(byId["lbl-t-limit"]?.expected_output.mustShow, ["£120,000"]);
  assert.equal(byId["lbl-t-limit"]?.expected_output.intents, undefined);
  assert.equal(byId["lbl-t-limit"]?.metadata.status, "active");
  assert.deepEqual(byId["lbl-t-good"]?.expected_output.intents, ["coverage"]);
  assert.deepEqual(byId["lbl-t-good"]?.expected_output.tools, ["getFscsCoverage"]);
  assert.equal(byId["lbl-t-split"]?.metadata.status, "draft");
  assert.match(byId["lbl-t-split"]?.expected_output.why ?? "", /^Labellers disagree/);
  assert.equal(byId["lbl-t-open"]?.metadata.status, "draft");
  // A row says what the labelled answer ran against, so a later run on other versions is seen as such.
  assert.equal(
    byId["lbl-t-limit"]?.metadata.provenance.labelledAgainst?.versions.classifyPrompt,
    "k1",
  );
  assert.deepEqual(datasetProblems(rows.map((r) => JSON.stringify(r)).join("\n")), []);
});

test("rows from labels run through the real turn: the fixed limit question passes, a value never shown fails", async () => {
  const rows = rowsFromLabels([
    label("t-limit", "What's the FSCS limit?", "owner", "partially_answered", "£120,000"),
    label("t-never", "What's the FSCS limit?", "owner", "partially_answered", "£85,000"),
  ]);
  const results = await runRoutingFiguresSuite(rows);
  assert.deepEqual(
    results.map((r) => [r.id, r.problems]),
    [
      ["lbl-t-limit", []],
      ["lbl-t-never", ["not shown: £85,000"]],
    ],
  );
});
