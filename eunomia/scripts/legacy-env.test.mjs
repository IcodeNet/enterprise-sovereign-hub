import assert from "node:assert/strict";
import test from "node:test";
import { assertNoLegacyEnv, findLegacyEnvKeys } from "./legacy-env-guard.mjs";
import { migrateEnvText } from "./migrate-env-names.mjs";

test("findLegacyEnvKeys finds JEVES_ and NEXT_PUBLIC_JEVES_ names only", () => {
  const keys = findLegacyEnvKeys({
    JEVES_ALLOWED_ORIGINS: "x",
    NEXT_PUBLIC_JEVES_BEARER_TOKEN: "y",
    EUNOMIA_ALLOWED_ORIGINS: "z",
    MY_JEVES_NOTE: "not ours",
  });
  assert.deepEqual(keys, ["JEVES_ALLOWED_ORIGINS", "NEXT_PUBLIC_JEVES_BEARER_TOKEN"]);
});

test("assertNoLegacyEnv passes when only new names are set", () => {
  assert.doesNotThrow(() => assertNoLegacyEnv({ EUNOMIA_ALLOWED_ORIGINS: "x" }));
});

test("assertNoLegacyEnv names every old variable and the fix", () => {
  assert.throws(
    () => assertNoLegacyEnv({ JEVES_CHANNEL_SECRET: "s", JEVES_ALLOWED_ORIGINS: "o" }),
    (error) =>
      error instanceof Error &&
      error.message.includes("JEVES_ALLOWED_ORIGINS, JEVES_CHANNEL_SECRET") &&
      error.message.includes("node scripts/migrate-env-names.mjs"),
  );
});

test("migrateEnvText renames keys, commented-out settings and references, nothing else", () => {
  const input = [
    "JEVES_ALLOWED_ORIGINS=http://localhost:3000",
    "export NEXT_PUBLIC_JEVES_BEARER_TOKEN=demo-customer-001",
    "  JEVES_EVAL_RUN_LOG_PATH=${JEVES_DATA_DIR}/run-log.jsonl",
    "# JEVES_DEMO_TOKENS={}",
    "# a comment mentioning JEVES_ stays as written",
    "OPENAI_API_KEY=sk-jeves-like-value",
  ].join("\n");

  const { text, count } = migrateEnvText(input);

  assert.equal(count, 5);
  assert.equal(
    text,
    [
      "EUNOMIA_ALLOWED_ORIGINS=http://localhost:3000",
      "export NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN=demo-customer-001",
      "  EUNOMIA_EVAL_RUN_LOG_PATH=${EUNOMIA_DATA_DIR}/run-log.jsonl",
      "# EUNOMIA_DEMO_TOKENS={}",
      "# a comment mentioning JEVES_ stays as written",
      "OPENAI_API_KEY=sk-jeves-like-value",
    ].join("\n"),
  );
});
