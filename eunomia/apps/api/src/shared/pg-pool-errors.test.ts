import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type pg from "pg";
import { CONNECTION_LOST, watchPoolErrors } from "./pg-pool-errors.js";

/** Records what was logged instead of writing it. */
function recordingLog() {
  const lines: string[] = [];
  return {
    lines,
    log: { warn: (_details: { err: unknown }, message: string) => void lines.push(message) },
  };
}

function watchedPool() {
  const pool = new EventEmitter();
  const recorded = recordingLog();
  watchPoolErrors(pool as unknown as pg.Pool, recorded.log);
  return { pool, lines: recorded.lines };
}

test("a checked-out connection that is lost is logged, not thrown (no listener would stop the server)", () => {
  const { pool, lines } = watchedPool();
  const client = new EventEmitter();
  pool.emit("connect", client);
  // An 'error' event with no listener throws; with the listener it is only logged.
  assert.doesNotThrow(() => client.emit("error", new Error("terminating connection")));
  assert.deepEqual(lines, [CONNECTION_LOST]);
});

test("a second error on the same connection is also caught (pg can report two)", () => {
  const { pool, lines } = watchedPool();
  const client = new EventEmitter();
  pool.emit("connect", client);
  client.emit("error", new Error("read ECONNRESET"));
  assert.doesNotThrow(() => client.emit("error", new Error("Connection terminated unexpectedly")));
  assert.equal(lines.length, 2);
});

test("a lost idle connection does not throw on the pool and is logged once, by the connection", () => {
  const { pool, lines } = watchedPool();
  const client = new EventEmitter();
  pool.emit("connect", client);
  // pg-pool raises both for an idle connection: the connection's own 'error', then the pool's.
  client.emit("error", new Error("connection ended"));
  assert.doesNotThrow(() => pool.emit("error", new Error("connection ended"), client));
  assert.deepEqual(lines, [CONNECTION_LOST]);
});

test("every connection the pool opens gets its own listener", () => {
  const { pool, lines } = watchedPool();
  const clients = [new EventEmitter(), new EventEmitter()];
  for (const client of clients) pool.emit("connect", client);
  for (const client of clients) client.emit("error", new Error("lost"));
  assert.equal(lines.length, clients.length);
});

test("the API's pool is watched (server.ts wires watchPoolErrors in)", async () => {
  const { databasePoolFor } = await import("../server.js");
  const saved = process.env.EUNOMIA_DATABASE_URL;
  // A pool opens no connection until it is used, so any address will do here.
  process.env.EUNOMIA_DATABASE_URL = "postgres://nobody@127.0.0.1:1/none";
  try {
    const hooks: Array<() => Promise<void>> = [];
    const app = {
      log: { warn: () => undefined },
      addHook: (_name: string, hook: () => Promise<void>) => void hooks.push(hook),
    };
    const pool = databasePoolFor(app as unknown as Parameters<typeof databasePoolFor>[0]);
    assert.ok(pool, "a pool is made when a database address is set");
    assert.ok(pool.listenerCount("connect") >= 1, "each new connection gets an error listener");
    assert.ok(pool.listenerCount("error") >= 1, "the pool's own error event has a listener");
    for (const hook of hooks) await hook();
  } finally {
    if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
    else process.env.EUNOMIA_DATABASE_URL = saved;
  }
});
