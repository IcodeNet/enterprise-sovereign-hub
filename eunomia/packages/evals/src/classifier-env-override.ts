const PRIMARY_CLASSIFIER_ENV_KEY = "EUNOMIA_PRIMARY_CLASSIFIER";

export async function withPrimaryClassifierOverride<T>(
  classifier: string,
  run: () => Promise<T> | T,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const previousClassifier = env[PRIMARY_CLASSIFIER_ENV_KEY];
  env[PRIMARY_CLASSIFIER_ENV_KEY] = classifier;

  try {
    return await run();
  } finally {
    if (previousClassifier === undefined) {
      delete env[PRIMARY_CLASSIFIER_ENV_KEY];
    } else {
      env[PRIMARY_CLASSIFIER_ENV_KEY] = previousClassifier;
    }
  }
}

export async function withRuleClassifier<T>(
  run: () => Promise<T> | T,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  return withPrimaryClassifierOverride("rule", run, env);
}
