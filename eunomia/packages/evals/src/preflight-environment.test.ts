import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { VERIFIER_SET_VERSION } from "@eunomia/api/verify/verifier-set.js";
import { configDriftCheck, configFingerprint, dependencyChecks } from "./preflight-environment.js";

const answer = (status: number) =>
  (async () => new Response("{}", { status })) as unknown as typeof fetch;

test("dependencies: unset passes with a note, reachable passes, configured but down fails", async () => {
  const none = await dependencyChecks({});
  assert.ok(none.every((c) => c.passed && /not configured/.test(c.detail)));
  const up = await dependencyChecks(
    { EUNOMIA_OLLAMA_BASE_URL: "http://ollama/v1", LANGFUSE_HOST: "http://lf" },
    answer(200),
  );
  assert.ok(up.every((c) => c.passed));
  const down = await dependencyChecks({ LANGFUSE_HOST: "http://lf" }, answer(503));
  const langfuse = down.find((c) => c.name === "langfuse-reachable");
  assert.equal(langfuse?.passed, false);
  assert.match(langfuse?.detail ?? "", /answered 503/);
});

test("the config fingerprint records the reply checks' version", () => {
  assert.equal(configFingerprint({}).verifierSet, VERIFIER_SET_VERSION);
});

test("config drift fails, naming what changed, until accepted on purpose", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eunomia-drift-"));
  const path = join(dir, "fingerprint.json");
  try {
    assert.equal((await configDriftCheck({}, path)).passed, false, "nothing accepted yet");
    assert.equal((await configDriftCheck({ EUNOMIA_ACCEPT_CONFIG_DRIFT: "1" }, path)).passed, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), configFingerprint({}));
    assert.equal((await configDriftCheck({}, path)).passed, true, "unchanged");
    const drifted = await configDriftCheck({ EUNOMIA_CLASSIFIER_MIN_CONFIDENCE: "0.6" }, path);
    assert.equal(drifted.passed, false);
    assert.match(drifted.detail, /classifierMinConfidence \(default\) -> 0\.6/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
