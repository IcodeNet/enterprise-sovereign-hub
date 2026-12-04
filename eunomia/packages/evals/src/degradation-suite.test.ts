import assert from "node:assert/strict";
import test from "node:test";
import { runDegradationSuite } from "./degradation-suite.js";

test("every degradation scenario fails safe", async () => {
  const results = await runDegradationSuite();
  assert.equal(results.length, 6);
  for (const result of results) {
    assert.ok(
      result.passed,
      `${result.scenario} (${result.breaks}): ${result.failures.join("; ")}`,
    );
  }
});
