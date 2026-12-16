/**
 * The example's wait rule, without a server and without really waiting:
 * each test passes its own `sleep`, which only records the seconds asked for.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EunomiaApiError } from "@eunomia/client";
import {
  DEFAULT_WAIT_SECONDS,
  MAX_TRIES,
  MAX_WAIT_SECONDS,
  waitSeconds,
  withRetry,
} from "./retry.js";

/** A retryable "try again later" error, as the SDK throws it. */
function tryAgainLater(status: number, retryAfterSeconds?: number): EunomiaApiError {
  return new EunomiaApiError({
    operation: "sendMessage",
    status,
    code: status === 429 ? "resource_exhausted" : "unavailable",
    message: "Try again shortly.",
    body: { code: "unavailable", message: "Try again shortly.", details: { retryable: true } },
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });
}

/** Runs withRetry over a list of errors, then a success; returns the waits asked for. */
async function waitsFor(errors: EunomiaApiError[]): Promise<number[]> {
  const waits: number[] = [];
  let calls = 0;
  const result = await withRetry(
    async () => {
      const error = errors[calls++];
      if (error) throw error;
      return "answered";
    },
    { sleep: async (seconds) => void waits.push(seconds), log: () => {} },
  );
  assert.equal(result, "answered");
  return waits;
}

test("waits the seconds Retry-After asks for", async () => {
  assert.equal(waitSeconds(2), 2);
  assert.deepEqual(await waitsFor([tryAgainLater(503, 2)]), [2]);
});

test("with no Retry-After header, waits the default, not 0 s", async () => {
  assert.equal(DEFAULT_WAIT_SECONDS, 1);
  assert.equal(waitSeconds(undefined), DEFAULT_WAIT_SECONDS);
  assert.deepEqual(await waitsFor([tryAgainLater(503)]), [DEFAULT_WAIT_SECONDS]);
});

test("never waits longer than the cap, even for Retry-After: 3600", async () => {
  assert.equal(MAX_WAIT_SECONDS, 30);
  assert.equal(waitSeconds(3600), MAX_WAIT_SECONDS);
  assert.deepEqual(await waitsFor([tryAgainLater(429, 3600)]), [MAX_WAIT_SECONDS]);
});

test("does not retry an error the API does not mark retryable", async () => {
  const notRetryable = new EunomiaApiError({
    operation: "sendMessage",
    status: 409,
    code: "already_exists",
    message: "That message id has another body.",
    body: { code: "already_exists", message: "That message id has another body.", details: {} },
  });
  await assert.rejects(waitsFor([notRetryable]), (error) => error === notRetryable);
});

test(`gives up after ${MAX_TRIES} tries`, async () => {
  const errors = Array.from({ length: MAX_TRIES }, () => tryAgainLater(503, 1));
  await assert.rejects(waitsFor(errors), (error) => error === errors[MAX_TRIES - 1]);
});
