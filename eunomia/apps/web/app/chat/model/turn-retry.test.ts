import assert from "node:assert/strict";
import test from "node:test";
import {
  backoffMs,
  canRetry,
  MAX_AUTO_RETRIES,
  retryAfterMs,
  retryDecision,
  waitSentence,
} from "./turn-retry";

const now = Date.parse("2026-11-05T10:00:00Z");
const half = () => 0.5;

test("Retry-After is read as seconds or as an HTTP date", () => {
  assert.equal(retryAfterMs("3"), 3_000);
  assert.equal(retryAfterMs("Thu, 05 Nov 2026 10:00:20 GMT", now), 20_000);
  assert.equal(retryAfterMs("Thu, 05 Nov 2026 09:00:00 GMT", now), 0);
  assert.equal(retryAfterMs(null), null);
  assert.equal(retryAfterMs("soon"), null);
});

test("only failures that trying again can help are retried; maintenance never is", () => {
  assert.equal(canRetry({ status: 0, body: {}, retryAfter: null }), true);
  assert.equal(
    canRetry({ status: 502, body: { upstreamUnavailable: true }, retryAfter: null }),
    true,
  );
  assert.equal(canRetry({ status: 500, body: { retryable: true }, retryAfter: null }), true);
  assert.equal(canRetry({ status: 429, body: {}, retryAfter: "2" }), true);
  assert.equal(canRetry({ status: 400, body: { retryable: false }, retryAfter: null }), false);
  assert.equal(canRetry({ status: 401, body: {}, retryAfter: null }), false);
  assert.equal(
    canRetry({
      status: 503,
      body: { errorClass: "maintenance", retryable: true },
      retryAfter: "60",
    }),
    false,
  );
});

test("a server error is retried twice with growing, jittered waits, then left to the customer", () => {
  const failed = { status: 500, body: { retryable: true }, retryAfter: null };
  assert.deepEqual(retryDecision(failed, 1, now, half), { retry: true, delayMs: 600 });
  assert.deepEqual(retryDecision(failed, 2, now, half), { retry: true, delayMs: 1_200 });
  assert.deepEqual(retryDecision(failed, MAX_AUTO_RETRIES + 1, now, half), {
    retry: false,
    retryable: true,
  });
  assert.equal(
    backoffMs(1, () => 0),
    450,
  );
  assert.equal(
    backoffMs(1, () => 1),
    750,
  );
  assert.deepEqual(retryDecision({ status: 400, body: {}, retryAfter: null }, 1, now), {
    retry: false,
    retryable: false,
  });
});

test("a 429 waits as long as asked when short, and tells the customer when long", () => {
  assert.deepEqual(retryDecision({ status: 429, body: {}, retryAfter: "2" }, 1, now), {
    retry: true,
    delayMs: 2_000,
  });
  assert.deepEqual(retryDecision({ status: 429, body: {}, retryAfter: "40" }, 1, now), {
    retry: false,
    retryable: true,
    waitMs: 40_000,
  });
  assert.equal(waitSentence(40_000), "Please wait 40 seconds, then try again.");
  assert.equal(waitSentence(150_000), "Please wait 3 minutes, then try again.");
});
