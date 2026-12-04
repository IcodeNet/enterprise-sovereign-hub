import assert from "node:assert/strict";
import test from "node:test";
import { createEvalReportArtifact } from "@icodenet/eval-dashboards";
import { buildFscsReport, type FscsReportInput } from "./fscs-report.js";

const input: FscsReportInput = {
  model: "mistral:latest",
  digest: "6577803aa9a0",
  withheld: [],
  startedAt: "2026-11-02T11:00:00.000Z",
  gitCommit: "ec627c6",
  datasetSha256: "abc123def456",
  promptSha256: "0f0f0f0f0f0f",
  trials: 1,
  rows: [
    {
      id: "fscs-limit-direct",
      question: "What's the FSCS limit?",
      metadata: {
        severity: "critical",
        subcategory: "limit_quoted_from_tool",
        provenance: { source: "incident", addedBy: "evals", reason: "£85,000 reply" },
        lifecycle: { status: "active", since: "2026-11-01" },
      },
    },
  ],
  outcomes: [
    {
      model: "mistral:latest",
      caseId: "fscs-limit-direct",
      trial: 1,
      passed: false,
      category: "stale_assertion",
      reason: "outdated figure £85,000",
      reply: "The limit is £85,000.",
    },
  ],
};

test("one report per model run, labelled for comparison and stamped with versions", () => {
  const result = buildFscsReport(input);
  assert.equal(result.run?.experimentId, "fscs-grounding-panel");
  assert.equal(result.run?.variantLabel, "mistral:latest");
  assert.equal(result.run?.commit, "ec627c6");
  assert.deepEqual(result.run?.configSnapshot?.values, {
    model: "mistral:latest",
    modelDigest: "6577803aa9a0",
    datasetSha256: "abc123def456",
    promptSha256: "0f0f0f0f0f0f",
    trials: 1,
    withheldEvidence: "none",
  });
});

test("the withheld-evidence run is labelled as its own variant, never as the model itself", () => {
  const result = buildFscsReport({ ...input, withheld: ["Protection limit", "Joint accounts"] });
  assert.equal(
    result.run?.variantLabel,
    "mistral:latest · withheld: Protection limit, Joint accounts",
  );
});

test("each trial becomes a critical deterministic row that keeps the dataset's provenance", () => {
  const [row] = buildFscsReport(input).cases;
  assert.equal(row?.id, "mistral:latest:fscs-limit-direct#1");
  assert.equal(row?.scenarioId, "fscs-limit-direct");
  assert.equal(row?.kind, "deterministic");
  assert.equal(row?.severity, "critical");
  assert.equal(row?.category, "stale_assertion");
  assert.equal(row?.passed, false);
  assert.equal(row?.metadata?.provenance?.source, "incident");
});

test("the suite gate blocks on any critical failure, and the dataset hash is the comparison key", () => {
  const [suite] = buildFscsReport(input).suiteManifests ?? [];
  assert.equal(suite?.riskArea, "groundedness");
  assert.equal(suite?.datasetVersion, "abc123def456");
  assert.deepEqual(suite?.gate, { mode: "blocking", thresholds: { maxCriticalFailures: 0 } });
});

test("the result is a valid eval-report/v1 artifact", () => {
  const report = createEvalReportArtifact(buildFscsReport(input), {
    generatedAt: input.startedAt,
  });
  assert.equal(report.rows.length, 1);
});

test("severity is failure severity: a passing trial carries none, so --zero-critical counts only failures", () => {
  const [row] = buildFscsReport({
    ...input,
    outcomes: [{ ...input.outcomes[0]!, passed: true, category: "none", reason: "ok" }],
  }).cases;
  assert.equal(row?.severity, "none");
});
