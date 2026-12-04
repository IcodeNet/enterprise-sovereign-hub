import test from "node:test";
import assert from "node:assert/strict";
import { parseSanitizeOnlineEventsArgs } from "./online-events-sanitizer-cli.js";

test("parseSanitizeOnlineEventsArgs keeps default path when no args", () => {
  assert.deepEqual(parseSanitizeOnlineEventsArgs([]), {
    pathOverride: null,
    dryRun: false,
    strict: false,
  });
});

test("parseSanitizeOnlineEventsArgs accepts --path override", () => {
  assert.deepEqual(parseSanitizeOnlineEventsArgs(["--path", "./tmp/events.jsonl"]), {
    pathOverride: "./tmp/events.jsonl",
    dryRun: false,
    strict: false,
  });
});

test("parseSanitizeOnlineEventsArgs accepts --dry-run and --strict", () => {
  assert.deepEqual(
    parseSanitizeOnlineEventsArgs(["--path", "./tmp/events.jsonl", "--dry-run", "--strict"]),
    {
      pathOverride: "./tmp/events.jsonl",
      dryRun: true,
      strict: true,
    },
  );
});

test("parseSanitizeOnlineEventsArgs ignores a standalone -- separator", () => {
  assert.deepEqual(parseSanitizeOnlineEventsArgs(["--", "--path", "./tmp/events.jsonl"]), {
    pathOverride: "./tmp/events.jsonl",
    dryRun: false,
    strict: false,
  });
});

test("parseSanitizeOnlineEventsArgs rejects missing --path value", () => {
  assert.throws(() => {
    parseSanitizeOnlineEventsArgs(["--path"]);
  }, /--path requires a non-empty value/);
});

test("parseSanitizeOnlineEventsArgs rejects unknown arguments", () => {
  assert.throws(() => {
    parseSanitizeOnlineEventsArgs(["--unknown"]);
  }, /usage: pnpm eval:online:sanitize/);
});
