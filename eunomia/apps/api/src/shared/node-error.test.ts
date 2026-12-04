import assert from "node:assert/strict";
import test from "node:test";

import {
  hasErrorCode,
  hasErrorCodeValue,
  isEexistError,
  isEnoentError,
  isEpermError,
} from "./node-error.js";

test("hasErrorCode returns true for Node-style error objects with string code", () => {
  const err = Object.assign(new Error("missing"), { code: "ENOENT" });
  assert.equal(hasErrorCode(err), true);
  if (hasErrorCode(err)) {
    assert.equal(err.code, "ENOENT");
  }
});

test("hasErrorCode returns false for missing or non-string code", () => {
  assert.equal(hasErrorCode(new Error("plain")), false);
  assert.equal(hasErrorCode({ code: 404 }), false);
  assert.equal(hasErrorCode(null), false);
  assert.equal(hasErrorCode("ENOENT"), false);
});

test("hasErrorCodeValue matches only the requested code", () => {
  const enoentError = Object.assign(new Error("missing"), { code: "ENOENT" });
  const epermError = Object.assign(new Error("denied"), { code: "EPERM" });

  assert.equal(hasErrorCodeValue(enoentError, "ENOENT"), true);
  assert.equal(hasErrorCodeValue(epermError, "ENOENT"), false);
  assert.equal(hasErrorCodeValue(new Error("plain"), "ENOENT"), false);
});

test("isEnoentError matches only ENOENT", () => {
  assert.equal(isEnoentError(Object.assign(new Error("missing"), { code: "ENOENT" })), true);
  assert.equal(isEnoentError(Object.assign(new Error("denied"), { code: "EPERM" })), false);
  assert.equal(isEnoentError(new Error("plain")), false);
});

test("isEexistError matches only EEXIST", () => {
  assert.equal(isEexistError(Object.assign(new Error("exists"), { code: "EEXIST" })), true);
  assert.equal(isEexistError(Object.assign(new Error("missing"), { code: "ENOENT" })), false);
  assert.equal(isEexistError(new Error("plain")), false);
});

test("isEpermError matches only EPERM", () => {
  assert.equal(isEpermError(Object.assign(new Error("denied"), { code: "EPERM" })), true);
  assert.equal(isEpermError(Object.assign(new Error("missing"), { code: "ENOENT" })), false);
  assert.equal(isEpermError(new Error("plain")), false);
});
