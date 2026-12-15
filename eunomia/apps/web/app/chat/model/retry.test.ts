import assert from "node:assert/strict";
import test from "node:test";
import { MAX_RETRY_AFTER_WAIT_MS, nextRetryDelayMs, streamRetryDelayMs } from "./retry";

test("a refused stream waits at least as long as the server's Retry-After asks", () => {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.ok(streamRetryDelayMs(attempt, "5") >= 5_000, `attempt ${attempt}`);
  }
});

test("without a usable Retry-After the usual backoff applies", () => {
  for (const header of [null, "", "soon", "-3"]) {
    const delay = streamRetryDelayMs(1, header);
    assert.ok(delay < 500, `${String(header)} gave ${delay} ms`);
  }
  assert.ok(nextRetryDelayMs(1) < 500);
});

test("a very long Retry-After is capped, so the developer view never waits for hours", () => {
  assert.equal(streamRetryDelayMs(1, "86400"), MAX_RETRY_AFTER_WAIT_MS);
});
