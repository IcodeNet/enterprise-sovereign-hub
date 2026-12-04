import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDevEnvironment,
  isSwitchOff,
  planDevLangfuse,
  withLocalLangfuse,
} from "./dev-env.mjs";

test("development launcher exposes only profiles accepted by the API token map", () => {
  const env = buildDevEnvironment({});

  assert.equal(
    env.NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS,
    "demo-customer-001,demo-customer-002,demo-customer-003,demo-customer-004,demo-customer-005,demo-customer-006",
  );
  assert.equal(env.EUNOMIA_ALLOWED_ORIGINS, "http://localhost:3000");
  assert.equal(env.EUNOMIA_OLLAMA_BASE_URL, "http://localhost:11434/v1");
  assert.equal(buildDevEnvironment({ EUNOMIA_OLLAMA_BASE_URL: "" }).EUNOMIA_OLLAMA_BASE_URL, "");
});

test("development launcher hides missing or mismatched demo identities", () => {
  const env = buildDevEnvironment({
    EUNOMIA_AUTH_TOKENS_JSON: JSON.stringify({
      "demo-customer-002": { customerId: "customer-002", role: "customer" },
      "demo-customer-001": { customerId: "customer-999", role: "customer" },
      "demo-reviewer-001": { customerId: "customer-001", role: "reviewer" },
    }),
    EUNOMIA_ALLOWED_ORIGINS: "http://localhost:3100",
  });

  assert.equal(env.NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS, "demo-customer-002");
  assert.equal(env.EUNOMIA_ALLOWED_ORIGINS, "http://localhost:3100");
});

test("development launcher reports malformed auth configuration", () => {
  assert.throws(() => buildDevEnvironment({ EUNOMIA_AUTH_TOKENS_JSON: "not-json" }), SyntaxError);
  assert.throws(() => buildDevEnvironment({ EUNOMIA_AUTH_TOKENS_JSON: "[]" }), {
    message: "EUNOMIA_AUTH_TOKENS_JSON must be a JSON object.",
  });
});

test("pnpm dev starts the local Langfuse by default", () => {
  assert.equal(planDevLangfuse({}), "local");
  assert.equal(planDevLangfuse({ LANGFUSE_HOST: "http://localhost:3001/" }), "local");
});

test("pnpm dev leaves Langfuse alone when it is turned off or points elsewhere", () => {
  assert.equal(planDevLangfuse({ EUNOMIA_DEV_LANGFUSE: "off" }), "off");
  assert.equal(planDevLangfuse({ EUNOMIA_DEV_LANGFUSE: "FALSE" }), "off");
  assert.equal(planDevLangfuse({ LANGFUSE_HOST: "https://cloud.langfuse.com" }), "external");
});

test("the local Langfuse keys fill gaps but never replace your own values", () => {
  assert.deepEqual(withLocalLangfuse({}), {
    LANGFUSE_HOST: "http://localhost:3001",
    LANGFUSE_PUBLIC_KEY: "pk-lf-eunomia-local",
    LANGFUSE_SECRET_KEY: "sk-lf-eunomia-local",
  });
  assert.equal(
    withLocalLangfuse({ LANGFUSE_PUBLIC_KEY: "pk-mine" }).LANGFUSE_PUBLIC_KEY,
    "pk-mine",
  );
});

test("a command-line flag wins over EUNOMIA_DEV_LANGFUSE for one run", () => {
  assert.equal(planDevLangfuse({}, ["--no-langfuse"]), "off");
  assert.equal(planDevLangfuse({ EUNOMIA_DEV_LANGFUSE: "off" }, ["--langfuse"]), "local");
});

test("isSwitchOff reads the usual off words and treats anything else as on", () => {
  for (const value of ["off", "0", "false", "No", " OFF "]) assert.equal(isSwitchOff(value), true);
  for (const value of ["on", "1", "true", "", undefined]) assert.equal(isSwitchOff(value), false);
});
