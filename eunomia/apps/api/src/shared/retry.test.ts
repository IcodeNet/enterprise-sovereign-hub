import assert from "node:assert/strict";
import test from "node:test";
import {
  abortableSleep,
  assertOk,
  HttpStatusError,
  isRetryableError,
  retryAfterMs,
  retryDelayMs,
  withRetry,
} from "./retry.js";

const noWait = async () => {};
const http = (status: number, retryAfter: number | null = null) =>
  new HttpStatusError(`answered ${status}`, status, retryAfter);

test("only what trying again can help is retried", () => {
  for (const status of [408, 425, 429, 500, 502, 503])
    assert.equal(isRetryableError(http(status)), true);
  for (const status of [400, 401, 403, 404, 422])
    assert.equal(isRetryableError(http(status)), false);
  assert.equal(isRetryableError(Object.assign(new Error("t"), { name: "TimeoutError" })), true);
  assert.equal(isRetryableError(Object.assign(new Error("reset"), { code: "ECONNRESET" })), true);
  assert.equal(
    isRetryableError(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })),
    true,
  );
  assert.equal(isRetryableError(new Error("schema mismatch")), false);
  assert.equal(isRetryableError("a string"), false);
});

test("Retry-After is read in seconds or as an HTTP date, and a non-2xx keeps it", () => {
  const now = Date.parse("2026-11-05T10:00:00Z");
  assert.equal(retryAfterMs("2", now), 2_000);
  assert.equal(retryAfterMs("Thu, 05 Nov 2026 10:00:07 GMT", now), 7_000);
  assert.equal(retryAfterMs("later", now), null);
  assert.throws(
    () => assertOk(new Response("", { status: 429, headers: { "retry-after": "3" } }), "Langfuse"),
    (error: unknown) =>
      error instanceof HttpStatusError && error.status === 429 && error.retryAfterMs === 3_000,
  );
  const ok = new Response("{}", { status: 200 });
  assert.equal(assertOk(ok, "Langfuse"), ok);
});

test("waits are jittered and grow, capped; Retry-After is used when given", () => {
  assert.equal(retryDelayMs(http(503), 1, { random: () => 1 }), 200);
  assert.equal(retryDelayMs(http(503), 3, { random: () => 1 }), 800);
  assert.equal(retryDelayMs(http(503), 3, { random: () => 0 }), 0);
  assert.equal(retryDelayMs(http(503), 10, { random: () => 1 }), 5_000);
  assert.equal(retryDelayMs(http(429, 1_500), 1, { random: () => 0 }), 1_500);
});

test("a passing failure is retried until it succeeds; a rejected request fails at once", async () => {
  let calls = 0;
  const waits: number[] = [];
  const result = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw http(503);
      return "done";
    },
    { sleep: noWait, random: () => 1, onRetry: ({ delayMs }) => waits.push(delayMs) },
  );
  assert.equal(result, "done");
  assert.deepEqual(waits, [200, 400]);

  calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        throw http(400);
      },
      { sleep: noWait },
    ),
    HttpStatusError,
  );
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        throw http(503);
      },
      { sleep: noWait, attempts: 3 },
    ),
  );
  assert.equal(calls, 3, "gives up after the attempts allowed");
});

test("a 429 asking for longer than allowed is not waited out", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        throw http(429, 60_000);
      },
      { sleep: noWait, maxRetryAfterMs: 5_000 },
    ),
  );
  assert.equal(calls, 1);
});

test("a deadline cuts a wait short and stops retrying", async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = withRetry(
    async () => {
      calls += 1;
      throw http(503);
    },
    { signal: controller.signal, baseDelayMs: 60_000, random: () => 1, attempts: 5 },
  );
  setTimeout(() => controller.abort(new Error("turn deadline")), 10);
  await assert.rejects(pending, /turn deadline/);
  assert.equal(calls, 1);
  await assert.rejects(abortableSleep(10, AbortSignal.abort(new Error("gone"))), /gone/);
});
