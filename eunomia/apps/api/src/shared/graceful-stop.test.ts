/**
 * E10 item 6 (docs/industrialisation/18-e10-deployment-inventory.md, section 4):
 * the API stops gracefully. When the platform asks it to stop (SIGTERM, or
 * Ctrl+C in a terminal, which sends SIGINT), it closes the Fastify server
 * once, so requests already running finish and the close steps run, then
 * exits 0. A close that fails or takes too long exits non-zero, and a second
 * signal while closing exits at once. The process and its exit are injected:
 * these tests never send a signal to the test runner.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import Fastify from "fastify";
import { DEFAULT_TURN_DEADLINE_MS, TURN_TRACE_WRITTEN_BY_MS } from "../routes/chat-turn.js";
import {
  EXIT_CLEAN,
  EXIT_STOP_FAILED,
  GRACEFUL_STOP_LIMIT_MS,
  LONGEST_REQUEST_MS,
  PLATFORM_STOP_GRACE_MS,
  STOP_SIGNALS,
  closeConnectionsWhileStopping,
  stopGracefullyOnSignals,
} from "./graceful-stop.js";

/** Placeholder until a promise hands over its resolve function. */
const noop = (): void => {};
const quietLog = { info: noop, error: noop };

/** A stand-in for `process`: signals are emitted by hand, nothing is sent to the runner. */
function fakeProcess(): EventEmitter {
  return new EventEmitter();
}

/** Records every exit code asked for, instead of ending the test runner. */
function exitRecorder(): { codes: number[]; exit: (code: number) => void; next: Promise<number> } {
  const codes: number[] = [];
  let resolveNext: (code: number) => void = noop;
  const next = new Promise<number>((resolve) => (resolveNext = resolve));
  return {
    codes,
    exit: (code) => {
      codes.push(code);
      resolveNext(code);
    },
    next,
  };
}

/** Long enough for a prompt exit, far shorter than any limit a test sets when it waits. */
const PROMPT_EXIT_MS = 1_000;

/** The exit code, or a failure if no exit came within PROMPT_EXIT_MS. */
async function promptExit(next: Promise<number>): Promise<number> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no exit in time")), PROMPT_EXIT_MS);
  });
  try {
    return await Promise.race([next, late]);
  } finally {
    clearTimeout(timer);
  }
}

test("listens for SIGTERM (a platform's stop) and SIGINT (Ctrl+C)", () => {
  assert.deepEqual([...STOP_SIGNALS].sort(), ["SIGINT", "SIGTERM"]);
  const signals = fakeProcess();
  stopGracefullyOnSignals({
    close: async () => {},
    exit: () => {},
    signals,
    log: quietLog,
  });
  for (const signal of STOP_SIGNALS) assert.equal(signals.listenerCount(signal), 1, signal);
});

test("the first signal closes the server once and exits 0 when close finishes", async () => {
  const signals = fakeProcess();
  const exits = exitRecorder();
  let closes = 0;
  stopGracefullyOnSignals({
    close: async () => {
      closes += 1;
    },
    exit: exits.exit,
    signals,
    log: quietLog,
  });
  signals.emit("SIGTERM");
  assert.equal(await promptExit(exits.next), EXIT_CLEAN);
  assert.equal(closes, 1);
  assert.deepEqual(exits.codes, [EXIT_CLEAN]);
});

test("a request already running finishes before the exit; the close steps run", async () => {
  const app = Fastify();
  closeConnectionsWhileStopping(app);
  let release: () => void = noop;
  let entered: () => void = noop;
  const inside = new Promise<void>((resolve) => (entered = resolve));
  app.get("/slow", async () => {
    entered();
    await new Promise<void>((resolve) => (release = resolve));
    return { done: true };
  });
  let closeHookRan = false;
  app.addHook("onClose", async () => {
    closeHookRan = true;
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no test server address");

  const signals = fakeProcess();
  const exits = exitRecorder();
  stopGracefullyOnSignals({ close: () => app.close(), exit: exits.exit, signals, log: quietLog });

  const pending = fetch(`http://127.0.0.1:${address.port}/slow`);
  await inside;
  signals.emit("SIGTERM");
  // Closing waits for the running request: no exit yet.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(exits.codes, []);

  release();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { done: true });
  assert.equal(await promptExit(exits.next), EXIT_CLEAN);
  assert.equal(closeHookRan, true);
});

test("a close that fails exits non-zero", async () => {
  const signals = fakeProcess();
  const exits = exitRecorder();
  stopGracefullyOnSignals({
    close: async () => {
      throw new Error("pool would not end");
    },
    exit: exits.exit,
    signals,
    log: quietLog,
  });
  signals.emit("SIGTERM");
  assert.equal(await promptExit(exits.next), EXIT_STOP_FAILED);
  assert.notEqual(EXIT_STOP_FAILED, EXIT_CLEAN);
});

test("a close that outlasts the limit exits non-zero, once", async () => {
  const signals = fakeProcess();
  const exits = exitRecorder();
  let finishClose: () => void = noop;
  stopGracefullyOnSignals({
    close: () => new Promise<void>((resolve) => (finishClose = resolve)),
    exit: exits.exit,
    signals,
    log: quietLog,
    limitMs: 20,
  });
  signals.emit("SIGTERM");
  assert.equal(await promptExit(exits.next), EXIT_STOP_FAILED);
  // A close that finishes late does not exit a second time.
  finishClose();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(exits.codes, [EXIT_STOP_FAILED]);
});

test("a second signal while closing forces the exit at once, without a second close", async () => {
  const signals = fakeProcess();
  const exits = exitRecorder();
  let closes = 0;
  stopGracefullyOnSignals({
    close: () => {
      closes += 1;
      return new Promise<void>(() => {});
    },
    exit: exits.exit,
    signals,
    log: quietLog,
    limitMs: 60_000,
  });
  signals.emit("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(exits.codes, []);
  signals.emit("SIGINT");
  assert.equal(await promptExit(exits.next), EXIT_STOP_FAILED);
  assert.equal(closes, 1);
  assert.deepEqual(exits.codes, [EXIT_STOP_FAILED]);
});

test("the limit leaves room for the longest normal request, a chat turn", () => {
  assert.ok(GRACEFUL_STOP_LIMIT_MS > DEFAULT_TURN_DEADLINE_MS);
});

test("the longest request is the chat turn's deadline plus its trace wait, not a copy of it", () => {
  assert.equal(LONGEST_REQUEST_MS, TURN_TRACE_WRITTEN_BY_MS);
  assert.ok(LONGEST_REQUEST_MS > DEFAULT_TURN_DEADLINE_MS);
});

test("the limit stays below the platform's wait before it forces the stop", () => {
  assert.ok(GRACEFUL_STOP_LIMIT_MS < PLATFORM_STOP_GRACE_MS);
});

test("the compose file gives the API exactly the platform's wait", () => {
  // eunomia/docker-compose.yml, from apps/api/src/shared/.
  const compose = readFileSync(new URL("../../../../docker-compose.yml", import.meta.url), "utf8");
  const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  web:"));
  const match = /\n {4}stop_grace_period: (\d+)s\n/.exec(api);
  assert.ok(match, "the api service sets stop_grace_period in seconds");
  assert.equal(Number(match[1]) * 1_000, PLATFORM_STOP_GRACE_MS);
});
