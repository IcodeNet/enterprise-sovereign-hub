import assert from "node:assert/strict";
import test from "node:test";
import { withPrimaryClassifierOverride, withRuleClassifier } from "./classifier-env-override.js";

test("withRuleClassifier sets classifier for callback and restores previous env", async () => {
  const env: NodeJS.ProcessEnv = {
    EUNOMIA_PRIMARY_CLASSIFIER: "openai",
  };

  const valueInsideCallback = await withRuleClassifier(async () => {
    return env.EUNOMIA_PRIMARY_CLASSIFIER;
  }, env);

  assert.equal(valueInsideCallback, "rule");
  assert.equal(env.EUNOMIA_PRIMARY_CLASSIFIER, "openai");
});

test("withPrimaryClassifierOverride removes env key when it was missing", async () => {
  const env: NodeJS.ProcessEnv = {};

  await withPrimaryClassifierOverride(
    "rule",
    async () => {
      assert.equal(env.EUNOMIA_PRIMARY_CLASSIFIER, "rule");
    },
    env,
  );

  assert.equal("EUNOMIA_PRIMARY_CLASSIFIER" in env, false);
});

test("withPrimaryClassifierOverride restores env key when callback throws", async () => {
  const env: NodeJS.ProcessEnv = {
    EUNOMIA_PRIMARY_CLASSIFIER: "openai",
  };

  await assert.rejects(
    () =>
      withPrimaryClassifierOverride(
        "rule",
        async () => {
          throw new Error("expected failure");
        },
        env,
      ),
    /expected failure/,
  );

  assert.equal(env.EUNOMIA_PRIMARY_CLASSIFIER, "openai");
});
