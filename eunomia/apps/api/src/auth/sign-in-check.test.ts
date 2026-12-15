import assert from "node:assert/strict";
import test from "node:test";
import {
  isPersonSignInCheck,
  isSignInCheck,
  markPlatformKeyCheck,
  markSignInCheck,
} from "./sign-in-check.js";
import { authenticateRequest } from "./auth.js";
import { platformAuthenticator } from "../platform/authenticate.js";
import { MemoryPlatformKeyStore } from "../platform/keys.js";

const check = async () => undefined;
const keyCheck = async () => undefined;

test("markSignInCheck marks the function it is given and returns it unchanged", () => {
  assert.equal(isSignInCheck(check), false);
  assert.equal(markSignInCheck(check), check);
  assert.equal(isSignInCheck(check), true);
  assert.equal(isSignInCheck(undefined), false);
});

test("the API's real sign-in checks carry the mark", () => {
  assert.equal(isSignInCheck(authenticateRequest), true);
  const forScope = platformAuthenticator(new MemoryPlatformKeyStore());
  assert.equal(isSignInCheck(forScope("runtime")), true);
});

test("a person's sign-in check is told apart from a platform-key check (for the role guard)", () => {
  assert.equal(isPersonSignInCheck(authenticateRequest), true);
  const forScope = platformAuthenticator(new MemoryPlatformKeyStore());
  assert.equal(isPersonSignInCheck(forScope("runtime")), false);
  assert.equal(isSignInCheck(forScope("config")), true);
  assert.equal(markPlatformKeyCheck(keyCheck), keyCheck);
  assert.equal(isSignInCheck(keyCheck), true);
  assert.equal(isPersonSignInCheck(keyCheck), false);
  assert.equal(isPersonSignInCheck(undefined), false);
});
