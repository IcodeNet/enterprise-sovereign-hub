import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type pg from "pg";
import {
  CHECKED_OUT_CONNECTION_LOST,
  IDLE_CONNECTION_LOST,
  watchPoolErrors,
} from "./pg-pool-errors.js";

/** Records what was logged instead of writing it. */
function recordingLog() {
  const lines: string[] = [];
  return {
    lines,
    log: { warn: (_details: { err: unknown }, message: string) => void lines.push(message) },
  };
}

test("a checked-out connection that is lost is logged, not thrown (no listener would stop the server)", () => {
  const pool = new EventEmitter();
  const { lines, log } = recordingLog();
  watchPoolErrors(pool as unknown as pg.Pool, log);
  const client = new EventEmitter();
  pool.emit("connect", client);
  // An 'error' event with no listener throws; with the listener it is only logged.
  assert.doesNotThrow(() => client.emit("error", new Error("terminating connection")));
  assert.deepEqual(lines, [CHECKED_OUT_CONNECTION_LOST]);
});

test("an idle connection that is lost is logged on the pool, as before", () => {
  const pool = new EventEmitter();
  const { lines, log } = recordingLog();
  watchPoolErrors(pool as unknown as pg.Pool, log);
  assert.doesNotThrow(() => pool.emit("error", new Error("connection ended")));
  assert.deepEqual(lines, [IDLE_CONNECTION_LOST]);
});

test("every connection the pool opens gets its own listener", () => {
  const pool = new EventEmitter();
  const { lines, log } = recordingLog();
  watchPoolErrors(pool as unknown as pg.Pool, log);
  const clients = [new EventEmitter(), new EventEmitter()];
  for (const client of clients) pool.emit("connect", client);
  for (const client of clients) client.emit("error", new Error("lost"));
  assert.equal(lines.length, clients.length);
});
