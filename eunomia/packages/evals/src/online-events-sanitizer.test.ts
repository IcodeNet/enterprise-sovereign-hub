import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  sanitizeOnlineEventsFile,
  type OnlineEventsSanitizeResult,
} from "./online-events-sanitizer.js";
import { withTempDir } from "./test-temp-dir.js";

function assertSanitizeSummary(
  result: OnlineEventsSanitizeResult,
  expected: Partial<OnlineEventsSanitizeResult>,
): void {
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(result[key as keyof OnlineEventsSanitizeResult], value);
  }
}

test("sanitizeOnlineEventsFile removes invalid lines and rewrites file", async () => {
  await withTempDir("eunomia-online-events-sanitize-", async (dir) => {
    const path = join(dir, "events.jsonl");
    await writeFile(
      path,
      [
        '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1}}',
        "not-json",
        '{"timestamp":"bad-shape"}',
      ].join("\n"),
      "utf8",
    );

    const result = await sanitizeOnlineEventsFile(path);
    assertSanitizeSummary(result, {
      missingFile: false,
      totalNonEmptyLines: 3,
      keptEvents: 1,
      droppedLines: 2,
      wouldRewrite: true,
      rewritten: true,
    });

    const rewritten = await readFile(path, "utf8");
    assert.equal(
      rewritten,
      '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1}}\n',
    );
  });
});

test("sanitizeOnlineEventsFile is a no-op when file is already clean", async () => {
  await withTempDir("eunomia-online-events-sanitize-", async (dir) => {
    const path = join(dir, "events.jsonl");
    const content =
      '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1}}\n';
    await writeFile(path, content, "utf8");

    const result = await sanitizeOnlineEventsFile(path);
    assertSanitizeSummary(result, {
      missingFile: false,
      totalNonEmptyLines: 1,
      keptEvents: 1,
      droppedLines: 0,
      wouldRewrite: false,
      rewritten: false,
    });

    const after = await readFile(path, "utf8");
    assert.equal(after, content);
  });
});

test("sanitizeOnlineEventsFile reports missing file without writing", async () => {
  await withTempDir("eunomia-online-events-sanitize-", async (dir) => {
    const path = join(dir, "missing", "events.jsonl");
    const result = await sanitizeOnlineEventsFile(path);
    assertSanitizeSummary(result, {
      missingFile: true,
      totalNonEmptyLines: 0,
      keptEvents: 0,
      droppedLines: 0,
      wouldRewrite: false,
      rewritten: false,
    });
  });
});

test("sanitizeOnlineEventsFile dry-run reports drops without rewriting file", async () => {
  await withTempDir("eunomia-online-events-sanitize-", async (dir) => {
    const path = join(dir, "events.jsonl");
    const content =
      '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1}}\nnot-json\n';
    await writeFile(path, content, "utf8");

    const result = await sanitizeOnlineEventsFile(path, { dryRun: true });
    assertSanitizeSummary(result, {
      missingFile: false,
      totalNonEmptyLines: 2,
      keptEvents: 1,
      droppedLines: 1,
      wouldRewrite: true,
      rewritten: false,
    });

    const after = await readFile(path, "utf8");
    assert.equal(after, content);
  });
});
