/**
 * Issue #230, item 3: requests left "executing" are counted and logged as a
 * warning; nothing is reset or run again.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { STUCK_EXECUTING_AFTER_MS, warnAboutStuckExecuting } from "./stuck-executing.js";

const NOW = Date.parse("2026-12-24T10:00:00.000Z");

function recordingLog() {
  const lines: { obj: Record<string, unknown>; msg: string }[] = [];
  return {
    lines,
    log: { warn: (obj: object, msg: string) => lines.push({ obj: obj as never, msg }) },
  };
}

test("stuck requests are counted from the claim time 10 minutes ago and logged once", async () => {
  const asked: string[] = [];
  const { lines, log } = recordingLog();
  const count = await warnAboutStuckExecuting(
    {
      countExecutingBefore: async (before) => {
        asked.push(before);
        return 2;
      },
    },
    log,
    () => NOW,
  );
  assert.equal(count, 2);
  assert.deepEqual(asked, [new Date(NOW - STUCK_EXECUTING_AFTER_MS).toISOString()]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.obj.stuckExecuting, 2);
  assert.match(lines[0]!.msg, /approval-stuck-executing\.md/);
});

test("no stuck requests: no warning", async () => {
  const { lines, log } = recordingLog();
  assert.equal(await warnAboutStuckExecuting({ countExecutingBefore: async () => 0 }, log), 0);
  assert.equal(lines.length, 0);
});

test("a count that cannot be read is logged and does not throw", async () => {
  const { lines, log } = recordingLog();
  const count = await warnAboutStuckExecuting(
    {
      countExecutingBefore: async () => {
        throw new Error("database unavailable");
      },
    },
    log,
  );
  assert.equal(count, null);
  assert.match(lines[0]!.msg, /could not be read/);
});
