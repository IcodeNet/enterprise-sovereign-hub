import assert from "node:assert/strict";
import test from "node:test";
import { withoutEnv } from "./test-env.js";

test("withoutEnv removes the settings for the body and restores them afterwards, even on failure", async () => {
  process.env.EUNOMIA_TEST_ENV_A = "kept";
  delete process.env.EUNOMIA_TEST_ENV_B;
  try {
    await assert.rejects(
      withoutEnv(["EUNOMIA_TEST_ENV_A", "EUNOMIA_TEST_ENV_B"], async () => {
        assert.equal(process.env.EUNOMIA_TEST_ENV_A, undefined);
        throw new Error("body failed");
      }),
      /body failed/,
    );
    assert.equal(process.env.EUNOMIA_TEST_ENV_A, "kept");
    assert.equal("EUNOMIA_TEST_ENV_B" in process.env, false);
  } finally {
    delete process.env.EUNOMIA_TEST_ENV_A;
  }
});
