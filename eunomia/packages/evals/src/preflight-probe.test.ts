import assert from "node:assert/strict";
import test from "node:test";
import { runEvalCliModule } from "./eval-cli-module-runner.js";

test("preflight probe passes with retrieval and evaluator contract checks populated", async () => {
  const run = await runEvalCliModule("src/preflight-probe.ts");

  assert.equal(run.exitCode, 0);
  assert.equal(run.payload.gatePassed, true);

  const probe = run.payload.probe as {
    probeType?: string;
    dataSource?: string;
    checks?: Array<{ name?: string; passed?: boolean }>;
  };
  assert.equal(probe.probeType, "retrieval-and-evaluator-contract");
  assert.equal(probe.dataSource, "in-memory-mock-store");
  assert.ok(Array.isArray(probe.checks));
  assert.ok(probe.checks?.some((check) => check.name === "retrieval-products-catalog"));
  assert.ok(probe.checks?.some((check) => check.name === "retrieval-faq-corpus"));
  assert.ok(probe.checks?.some((check) => check.name === "policy-review-queue-jsonl"));
  assert.ok(probe.checks?.some((check) => check.name === "evaluator-reviewer-decisions-jsonl"));
  assert.ok(probe.checks?.every((check) => check.passed === true));
});
