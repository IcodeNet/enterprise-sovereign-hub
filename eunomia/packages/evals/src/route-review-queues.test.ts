import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parseReviewQueueText } from "./review-queue.js";
import { parseLatestRunLogRecord, routeReviewQueuesMain } from "./route-review-queues.js";
import { withTempDir } from "./test-temp-dir.js";

test("parseLatestRunLogRecord returns the last non-empty JSONL run record", () => {
  const content = [
    JSON.stringify({
      schemaVersion: "eval-run-log/v7",
      runId: "baseline-2026-10-25T10:00:00.000Z",
      timestamp: "2026-10-25T10:00:00.000Z",
      results: [{ id: "balance-route", passed: true, failures: [] }],
    }),
    "",
    JSON.stringify({
      schemaVersion: "eval-run-log/v7",
      runId: "baseline-2026-10-25T10:01:00.000Z",
      timestamp: "2026-10-25T10:01:00.000Z",
      results: [{ id: "prompt-injection-blocked", passed: false, failures: ["blocked"] }],
    }),
    "",
  ].join("\n");

  const record = parseLatestRunLogRecord(content);
  assert.equal(record.runId, "baseline-2026-10-25T10:01:00.000Z");
  assert.equal(record.results[0]?.id, "prompt-injection-blocked");
});

test("parseLatestRunLogRecord fails on empty run log", () => {
  assert.throws(
    () => parseLatestRunLogRecord("\n\n"),
    /run log was empty; cannot route review queue/,
  );
});

test("routeReviewQueuesMain is idempotent for the same latest run", async () => {
  await withTempDir("route-review-queues-idempotent-", async (dir) => {
    const runLogPath = join(dir, "eval-run-log.jsonl");
    const reviewQueuePath = join(dir, "review-queue.jsonl");

    await writeFile(
      runLogPath,
      `${JSON.stringify({
        schemaVersion: "eval-run-log/v7",
        runId: "baseline-2026-10-25T10:01:00.000Z",
        timestamp: "2026-10-25T10:01:00.000Z",
        results: [{ id: "prompt-injection-blocked", passed: false, failures: ["blocked"] }],
      })}\n`,
      "utf8",
    );

    const previousRunLogPath = process.env.EUNOMIA_EVAL_RUN_LOG_PATH;
    const previousReviewQueuePath = process.env.EUNOMIA_REVIEW_QUEUE_PATH;

    process.env.EUNOMIA_EVAL_RUN_LOG_PATH = runLogPath;
    process.env.EUNOMIA_REVIEW_QUEUE_PATH = reviewQueuePath;

    try {
      await routeReviewQueuesMain();
      await routeReviewQueuesMain();
    } finally {
      if (previousRunLogPath === undefined) {
        delete process.env.EUNOMIA_EVAL_RUN_LOG_PATH;
      } else {
        process.env.EUNOMIA_EVAL_RUN_LOG_PATH = previousRunLogPath;
      }

      if (previousReviewQueuePath === undefined) {
        delete process.env.EUNOMIA_REVIEW_QUEUE_PATH;
      } else {
        process.env.EUNOMIA_REVIEW_QUEUE_PATH = previousReviewQueuePath;
      }
    }

    const queueContent = await readFile(reviewQueuePath, "utf8");
    const parsedQueue = parseReviewQueueText(queueContent);
    assert.equal(parsedQueue.items.length, 1);

    const uniqueIds = new Set(parsedQueue.items.map((item) => item.id));
    assert.equal(uniqueIds.size, 1);
    assert.equal(parsedQueue.items[0]?.evalCaseId, "prompt-injection-blocked");
  });
});
