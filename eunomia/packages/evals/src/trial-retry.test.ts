import assert from "node:assert/strict";
import test from "node:test";
import { isInfraError, runWithOneRetry } from "./trial-retry.js";

const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
const refused = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
  });

test("a timeout or a refused connection is an infrastructure error; a code bug is not", () => {
  assert.equal(isInfraError(timeout()), true);
  assert.equal(isInfraError(refused()), true);
  assert.equal(isInfraError(new Error("online model returned an empty reply")), false);
  assert.equal(isInfraError(new Error("unknown demo token demo-x")), false);
});

test("a trial that times out once and then answers counts as answered", async () => {
  let calls = 0;
  const result = await runWithOneRetry(async () => {
    calls += 1;
    if (calls === 1) throw timeout();
    return "reply";
  });
  assert.deepEqual(result, { ok: true, value: "reply", attempts: 2 });
});

test("two timeouts in a row are reported as an infrastructure error, not a wrong answer", async () => {
  const result = await runWithOneRetry(async () => {
    throw timeout();
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.infra, true);
  assert.equal(result.attempts, 2);
});

test("a code error is not retried: retrying could hide a real bug", async () => {
  let calls = 0;
  const result = await runWithOneRetry(async () => {
    calls += 1;
    throw new Error("online model returned an empty reply");
  });
  assert.equal(calls, 1);
  assert.equal(result.ok === false && result.infra, false);
});
