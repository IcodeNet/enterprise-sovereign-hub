import assert from "node:assert/strict";
import test from "node:test";
import {
  endedLine,
  isFinished,
  playedLine,
  PLAY_POLL_INTERVAL_MS,
  watchPlay,
  type PlayProgressView,
  type PlayStatus,
} from "./play-progress";

const view = (status: PlayStatus, played: number): PlayProgressView => ({
  status,
  file: "record-turns.jsonl",
  played,
  total: 4,
});
const noWait = async () => {};

test("only a running play is still worth waiting for", () => {
  assert.equal(isFinished("running"), false);
  for (const status of ["done", "failed", "interrupted"] as const) {
    assert.equal(isFinished(status), true, status);
  }
});

test("the count and the ending read in plain words", () => {
  assert.equal(playedLine({ played: 1, total: 4 }), "Played 1 of 4");
  assert.equal(
    endedLine({ status: "failed", error: "The play stopped: no model" }),
    "The play stopped: no model",
  );
  assert.match(endedLine({ status: "interrupted" }), /Score again to start it over/);
});

test("polling asks again and again while running, and stops at the first end", async () => {
  const readings = [view("running", 0), view("running", 2), view("done", 4), view("running", 9)];
  const waits: number[] = [];
  const shown: number[] = [];
  const last = await watchPlay(
    async () => readings.shift()!,
    (p) => shown.push(p.played),
    {
      signal: new AbortController().signal,
      sleep: async (ms) => void waits.push(ms),
    },
  );
  assert.equal(last?.status, "done");
  assert.deepEqual(shown, [0, 2, 4]);
  assert.deepEqual(waits, [PLAY_POLL_INTERVAL_MS, PLAY_POLL_INTERVAL_MS]);
  assert.equal(readings.length, 1, "nothing is read after the play ended");
});

test("polling stops at failed and at interrupted too", async () => {
  for (const status of ["failed", "interrupted"] as const) {
    let reads = 0;
    const last = await watchPlay(
      async () => (++reads < 3 ? view("running", reads) : view(status, 2)),
      () => {},
      { signal: new AbortController().signal, sleep: noWait },
    );
    assert.equal(last?.status, status);
    assert.equal(reads, 3);
  }
});

test("closing the player stops polling at once, with no further reads or updates", async () => {
  const controller = new AbortController();
  let reads = 0;
  const shown: number[] = [];
  const last = await watchPlay(
    async () => view("running", ++reads),
    (p) => {
      shown.push(p.played);
      if (p.played === 2) controller.abort();
    },
    { signal: controller.signal, sleep: noWait },
  );
  assert.equal(last, null);
  assert.deepEqual(shown, [1, 2]);
  assert.equal(reads, 2);
  // Aborted before the first reading: nothing is asked at all.
  let asked = false;
  await watchPlay(
    async () => {
      asked = true;
      return view("running", 0);
    },
    () => {},
    { signal: AbortSignal.abort(), sleep: noWait },
  );
  assert.equal(asked, false);
});

test("a wait is cut short when the player closes", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const polling = watchPlay(
    async () => view("running", 1),
    () => {},
    {
      signal: controller.signal,
      intervalMs: 60_000,
    },
  );
  setTimeout(() => controller.abort(), 20);
  assert.equal(await polling, null);
  assert.ok(Date.now() - started < 5000);
});
