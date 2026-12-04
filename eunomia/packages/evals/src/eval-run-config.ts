type Env = Record<string, string | undefined>;

type EvalRunConfigWarningReason =
  | "empty_value"
  | "legacy_env_var_used"
  | "legacy_overridden_by_preferred";

export interface EvalRunConfigWarning {
  envVar: string;
  reason: EvalRunConfigWarningReason;
  value: string;
  fallbackValue: string;
}

export interface EvalRunConfig {
  reviewerDecisionsPath: string;
  onlineEventsPath: string;
  reviewQueuePath: string;
  runLogPath: string;
  releaseDecisionsPath: string;
  evalDashboardsArtifactDir: string;
  warnings: EvalRunConfigWarning[];
}

const defaults = {
  reviewerDecisionsPath: "./data/reviewer-decisions.jsonl",
  onlineEventsPath: "./data/online-eval-events.jsonl",
  reviewQueuePath: "./data/review-queue.jsonl",
  runLogPath: "./data/eval-run-log.jsonl",
  releaseDecisionsPath: "./data/release-decisions.jsonl",
  evalDashboardsArtifactDir: "./data/eval-report-artifacts",
};

function readPreferredPath(
  env: Env,
  warnings: EvalRunConfigWarning[],
  envVar: string,
  fallbackValue: string,
): string {
  const rawValue = env[envVar];
  if (rawValue === undefined) {
    return fallbackValue;
  }

  if (rawValue.trim() === "") {
    warnings.push({
      envVar,
      reason: "empty_value",
      value: rawValue,
      fallbackValue,
    });
    return fallbackValue;
  }

  return rawValue;
}

function readReviewerDecisionsPath(env: Env, warnings: EvalRunConfigWarning[]): string {
  const preferredEnvVar = "EUNOMIA_REVIEWER_DECISIONS_PATH";
  const legacyEnvVar = "EUNOMIA_REVIEW_DECISIONS_PATH";

  const preferredRaw = env[preferredEnvVar];
  const legacyRaw = env[legacyEnvVar];

  if (preferredRaw !== undefined && preferredRaw.trim() !== "") {
    if (legacyRaw !== undefined && legacyRaw.trim() !== "" && legacyRaw !== preferredRaw) {
      warnings.push({
        envVar: legacyEnvVar,
        reason: "legacy_overridden_by_preferred",
        value: legacyRaw,
        fallbackValue: preferredRaw,
      });
    }
    return preferredRaw;
  }

  if (preferredRaw !== undefined && preferredRaw.trim() === "") {
    warnings.push({
      envVar: preferredEnvVar,
      reason: "empty_value",
      value: preferredRaw,
      fallbackValue: defaults.reviewerDecisionsPath,
    });
  }

  if (legacyRaw !== undefined && legacyRaw.trim() !== "") {
    warnings.push({
      envVar: legacyEnvVar,
      reason: "legacy_env_var_used",
      value: legacyRaw,
      fallbackValue: legacyRaw,
    });
    return legacyRaw;
  }

  if (legacyRaw !== undefined && legacyRaw.trim() === "") {
    warnings.push({
      envVar: legacyEnvVar,
      reason: "empty_value",
      value: legacyRaw,
      fallbackValue: defaults.reviewerDecisionsPath,
    });
  }

  return defaults.reviewerDecisionsPath;
}

export function buildEvalRunConfigFromEnv(env: Env = process.env): EvalRunConfig {
  const warnings: EvalRunConfigWarning[] = [];

  return {
    reviewerDecisionsPath: readReviewerDecisionsPath(env, warnings),
    onlineEventsPath: readPreferredPath(
      env,
      warnings,
      "EUNOMIA_ONLINE_EVAL_EVENTS_PATH",
      defaults.onlineEventsPath,
    ),
    reviewQueuePath: readPreferredPath(
      env,
      warnings,
      "EUNOMIA_REVIEW_QUEUE_PATH",
      defaults.reviewQueuePath,
    ),
    runLogPath: readPreferredPath(env, warnings, "EUNOMIA_EVAL_RUN_LOG_PATH", defaults.runLogPath),
    releaseDecisionsPath: readPreferredPath(
      env,
      warnings,
      "EUNOMIA_RELEASE_DECISIONS_PATH",
      defaults.releaseDecisionsPath,
    ),
    evalDashboardsArtifactDir: readPreferredPath(
      env,
      warnings,
      "EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR",
      defaults.evalDashboardsArtifactDir,
    ),
    warnings,
  };
}
