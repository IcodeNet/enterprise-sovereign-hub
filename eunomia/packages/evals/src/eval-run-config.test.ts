import test from "node:test";
import assert from "node:assert/strict";
import { buildEvalRunConfigFromEnv } from "./eval-run-config.js";

test("buildEvalRunConfigFromEnv keeps defaults with empty env", () => {
  const config = buildEvalRunConfigFromEnv({});

  assert.deepEqual(config, {
    reviewerDecisionsPath: "./data/reviewer-decisions.jsonl",
    onlineEventsPath: "./data/online-eval-events.jsonl",
    reviewQueuePath: "./data/review-queue.jsonl",
    runLogPath: "./data/eval-run-log.jsonl",
    releaseDecisionsPath: "./data/release-decisions.jsonl",
    evalDashboardsArtifactDir: "./data/eval-report-artifacts",
    warnings: [],
  });
});

test("buildEvalRunConfigFromEnv accepts preferred env overrides", () => {
  const config = buildEvalRunConfigFromEnv({
    EUNOMIA_REVIEWER_DECISIONS_PATH: "./tmp/reviewer-decisions.jsonl",
    EUNOMIA_ONLINE_EVAL_EVENTS_PATH: "./tmp/events.jsonl",
    EUNOMIA_REVIEW_QUEUE_PATH: "./tmp/review-queue.jsonl",
    EUNOMIA_EVAL_RUN_LOG_PATH: "./tmp/run-log.jsonl",
    EUNOMIA_RELEASE_DECISIONS_PATH: "./tmp/release-decisions.jsonl",
    EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR: "./tmp/eval-artifacts",
  });

  assert.equal(config.reviewerDecisionsPath, "./tmp/reviewer-decisions.jsonl");
  assert.equal(config.onlineEventsPath, "./tmp/events.jsonl");
  assert.equal(config.reviewQueuePath, "./tmp/review-queue.jsonl");
  assert.equal(config.runLogPath, "./tmp/run-log.jsonl");
  assert.equal(config.releaseDecisionsPath, "./tmp/release-decisions.jsonl");
  assert.equal(config.evalDashboardsArtifactDir, "./tmp/eval-artifacts");
  assert.deepEqual(config.warnings, []);
});

test("buildEvalRunConfigFromEnv falls back on empty values", () => {
  const config = buildEvalRunConfigFromEnv({
    EUNOMIA_REVIEWER_DECISIONS_PATH: "",
    EUNOMIA_ONLINE_EVAL_EVENTS_PATH: "   ",
    EUNOMIA_REVIEW_QUEUE_PATH: "",
    EUNOMIA_EVAL_RUN_LOG_PATH: "\t",
    EUNOMIA_RELEASE_DECISIONS_PATH: "",
    EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR: "",
  });

  assert.equal(config.reviewerDecisionsPath, "./data/reviewer-decisions.jsonl");
  assert.equal(config.onlineEventsPath, "./data/online-eval-events.jsonl");
  assert.equal(config.reviewQueuePath, "./data/review-queue.jsonl");
  assert.equal(config.runLogPath, "./data/eval-run-log.jsonl");
  assert.equal(config.releaseDecisionsPath, "./data/release-decisions.jsonl");
  assert.equal(config.evalDashboardsArtifactDir, "./data/eval-report-artifacts");
  assert.deepEqual(
    config.warnings.map((warning) => ({ envVar: warning.envVar, reason: warning.reason })),
    [
      { envVar: "EUNOMIA_REVIEWER_DECISIONS_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_ONLINE_EVAL_EVENTS_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_REVIEW_QUEUE_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_EVAL_RUN_LOG_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_RELEASE_DECISIONS_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR", reason: "empty_value" },
    ],
  );
});

test("buildEvalRunConfigFromEnv accepts legacy reviewer decisions env with warning", () => {
  const config = buildEvalRunConfigFromEnv({
    EUNOMIA_REVIEW_DECISIONS_PATH: "./tmp/legacy-reviewer-decisions.jsonl",
  });

  assert.equal(config.reviewerDecisionsPath, "./tmp/legacy-reviewer-decisions.jsonl");
  assert.deepEqual(config.warnings, [
    {
      envVar: "EUNOMIA_REVIEW_DECISIONS_PATH",
      reason: "legacy_env_var_used",
      value: "./tmp/legacy-reviewer-decisions.jsonl",
      fallbackValue: "./tmp/legacy-reviewer-decisions.jsonl",
    },
  ]);
});

test("buildEvalRunConfigFromEnv prefers new reviewer env over legacy and warns", () => {
  const config = buildEvalRunConfigFromEnv({
    EUNOMIA_REVIEWER_DECISIONS_PATH: "./tmp/new-reviewer-decisions.jsonl",
    EUNOMIA_REVIEW_DECISIONS_PATH: "./tmp/legacy-reviewer-decisions.jsonl",
  });

  assert.equal(config.reviewerDecisionsPath, "./tmp/new-reviewer-decisions.jsonl");
  assert.deepEqual(config.warnings, [
    {
      envVar: "EUNOMIA_REVIEW_DECISIONS_PATH",
      reason: "legacy_overridden_by_preferred",
      value: "./tmp/legacy-reviewer-decisions.jsonl",
      fallbackValue: "./tmp/new-reviewer-decisions.jsonl",
    },
  ]);
});
