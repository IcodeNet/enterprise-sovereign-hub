type Env = Record<string, string | undefined>;

export interface ExperimentMetadata {
  experimentId: string;
  baselineVersion: string;
  candidateVersion: string;
  datasetVersion: string;
}

export interface ExperimentMetadataWarning {
  envVar: string;
  value: string;
  reason: "empty";
  fallbackValue: string;
}

export interface ExperimentMetadataConfigFromEnv {
  metadata: ExperimentMetadata;
  warnings: ExperimentMetadataWarning[];
}

export const defaultExperimentMetadata: ExperimentMetadata = {
  experimentId: "eunomia-offline-baseline",
  baselineVersion: "baseline/v1",
  candidateVersion: "eunomia-candidate/current",
  datasetVersion: "baseline-v1",
};

function readText(
  env: Env,
  warnings: ExperimentMetadataWarning[],
  envVar: string,
  fallback: string,
): string {
  const value = env[envVar];
  if (value === undefined) {
    return fallback;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    warnings.push({
      envVar,
      value,
      reason: "empty",
      fallbackValue: fallback,
    });
    return fallback;
  }

  return trimmed;
}

export function buildExperimentMetadataConfigFromEnv(
  env: Env = process.env,
): ExperimentMetadataConfigFromEnv {
  const warnings: ExperimentMetadataWarning[] = [];
  const metadata: ExperimentMetadata = {
    experimentId: readText(
      env,
      warnings,
      "EUNOMIA_EVAL_EXPERIMENT_ID",
      defaultExperimentMetadata.experimentId,
    ),
    baselineVersion: readText(
      env,
      warnings,
      "EUNOMIA_EVAL_BASELINE_VERSION",
      defaultExperimentMetadata.baselineVersion,
    ),
    candidateVersion: readText(
      env,
      warnings,
      "EUNOMIA_EVAL_CANDIDATE_VERSION",
      defaultExperimentMetadata.candidateVersion,
    ),
    datasetVersion: readText(
      env,
      warnings,
      "EUNOMIA_EVAL_DATASET_VERSION",
      defaultExperimentMetadata.datasetVersion,
    ),
  };

  return {
    metadata,
    warnings,
  };
}

export function buildExperimentMetadataFromEnv(env: Env = process.env): ExperimentMetadata {
  return buildExperimentMetadataConfigFromEnv(env).metadata;
}
