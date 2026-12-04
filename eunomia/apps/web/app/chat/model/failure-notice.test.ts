import assert from "node:assert/strict";
import test from "node:test";
import { failureNotice } from "./failure-notice";

test("a failed turn shows the catalogue's wording and offers a retry when the API says so", () => {
  assert.deepEqual(
    failureNotice(500, {
      errorClass: "internal",
      reply: "Something went wrong on our side. Nothing has changed.",
      retryable: true,
    }),
    { message: "Something went wrong on our side. Nothing has changed.", retryable: true },
  );
});

test("older error bodies still show their error, without a retry", () => {
  assert.deepEqual(failureNotice(400, { error: "invalid request" }), {
    message: "invalid request",
    retryable: false,
  });
  assert.deepEqual(failureNotice(502, {}), { message: "Request failed (502)", retryable: false });
});
