import test from "node:test";
import assert from "node:assert/strict";
import {
  buildExperimentMetadataConfigFromEnv,
  buildExperimentMetadataFromEnv,
  defaultExperimentMetadata,
} from "./experiment-metadata.js";

test("buildExperimentMetadataFromEnv keeps defaults when env is empty", () => {
  const metadata = buildExperimentMetadataFromEnv({});
  assert.deepEqual(metadata, defaultExperimentMetadata);
});

test("buildExperimentMetadataFromEnv accepts explicit overrides", () => {
  const metadata = buildExperimentMetadataFromEnv({
    EUNOMIA_EVAL_EXPERIMENT_ID: "exp-2026-10-08",
    EUNOMIA_EVAL_BASELINE_VERSION: "baseline-sha-abc",
    EUNOMIA_EVAL_CANDIDATE_VERSION: "candidate-sha-def",
    EUNOMIA_EVAL_DATASET_VERSION: "dataset-v2",
  });

  assert.deepEqual(metadata, {
    experimentId: "exp-2026-10-08",
    baselineVersion: "baseline-sha-abc",
    candidateVersion: "candidate-sha-def",
    datasetVersion: "dataset-v2",
  });
});

test("buildExperimentMetadataConfigFromEnv warns and falls back on empty overrides", () => {
  const config = buildExperimentMetadataConfigFromEnv({
    EUNOMIA_EVAL_EXPERIMENT_ID: "   ",
    EUNOMIA_EVAL_BASELINE_VERSION: "",
  });

  assert.equal(config.metadata.experimentId, defaultExperimentMetadata.experimentId);
  assert.equal(config.metadata.baselineVersion, defaultExperimentMetadata.baselineVersion);
  assert.deepEqual(
    config.warnings.map((warning) => warning.envVar),
    ["EUNOMIA_EVAL_EXPERIMENT_ID", "EUNOMIA_EVAL_BASELINE_VERSION"],
  );
});
