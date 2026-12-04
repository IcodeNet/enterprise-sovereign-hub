import assert from "node:assert/strict";
import test from "node:test";
import { isSchemaId, sameVersionLabel, withoutLegacyPrefix } from "./schema-ids.js";

test("records written before the rename still count as the same schema", () => {
  assert.equal(isSchemaId("eval-run-log/v7", "eval-run-log/v7"), true);
  assert.equal(isSchemaId("jeves-eval-run-log/v7", "eval-run-log/v7"), true);
});

test("a different version, another schema or a non-string never matches", () => {
  assert.equal(isSchemaId("eval-run-log/v6", "eval-run-log/v7"), false);
  assert.equal(isSchemaId("jeves-score-config/v1", "eval-run-log/v7"), false);
  assert.equal(isSchemaId(undefined, "eval-run-log/v7"), false);
  assert.equal(isSchemaId(7, "eval-run-log/v7"), false);
});

test("only a leading jeves- prefix is ignored", () => {
  assert.equal(withoutLegacyPrefix("jeves-baseline/v1"), "baseline/v1");
  assert.equal(withoutLegacyPrefix("my-jeves-baseline/v1"), "my-jeves-baseline/v1");
  assert.equal(sameVersionLabel("jeves-baseline/v1", "baseline/v1"), true);
  assert.equal(sameVersionLabel("baseline/v1", "baseline/v2"), false);
});
