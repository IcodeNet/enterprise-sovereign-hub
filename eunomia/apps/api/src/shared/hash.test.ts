import assert from "node:assert/strict";
import test from "node:test";
import { isSha256Hex } from "./hash.js";

test("isSha256Hex accepts lowercase and uppercase 64-char hex", () => {
  const lower = "a".repeat(64);
  const upper = "B".repeat(64);

  assert.equal(isSha256Hex(lower), true);
  assert.equal(isSha256Hex(upper), true);
});

test("isSha256Hex rejects non-hex and wrong-length values", () => {
  assert.equal(isSha256Hex("g".repeat(64)), false);
  assert.equal(isSha256Hex("a".repeat(63)), false);
  assert.equal(isSha256Hex("a".repeat(65)), false);
  assert.equal(isSha256Hex(42), false);
  assert.equal(isSha256Hex(null), false);
});
