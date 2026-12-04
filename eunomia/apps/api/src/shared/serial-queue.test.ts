import assert from "node:assert/strict";
import test from "node:test";
import { SerialQueue } from "./serial-queue.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("operations run one at a time, in submission order", async () => {
  const queue = new SerialQueue();
  const log: string[] = [];
  const gate = deferred();

  const first = queue.run(async () => {
    log.push("first:start");
    await gate.promise;
    log.push("first:end");
  });
  const second = queue.run(async () => {
    log.push("second:start");
    log.push("second:end");
  });

  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ["first:start"]);

  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(log, ["first:start", "first:end", "second:start", "second:end"]);
});

test("run returns the operation's value", async () => {
  const queue = new SerialQueue();
  assert.equal(await queue.run(async () => 42), 42);
});

test("a failed operation rejects its caller but does not block the next one", async () => {
  const queue = new SerialQueue();
  const failing = queue.run(async () => {
    throw new Error("boom");
  });
  const next = queue.run(async () => "ok");

  await assert.rejects(failing, /boom/);
  assert.equal(await next, "ok");
});

test("concurrent read-modify-write calls do not lose updates", async () => {
  const queue = new SerialQueue();
  let stored = 0;
  const increment = () =>
    queue.run(async () => {
      const read = stored;
      await new Promise((r) => setImmediate(r));
      stored = read + 1;
    });

  await Promise.all(Array.from({ length: 20 }, increment));
  assert.equal(stored, 20);
});
