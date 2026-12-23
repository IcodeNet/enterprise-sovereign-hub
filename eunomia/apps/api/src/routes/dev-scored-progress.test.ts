/**
 * Playing a scored dataset answers at once and reports progress (issue #41),
 * with a stand-in for the chat route that can be held back, so a play can be
 * watched while it runs: 202 at once, progress up to done, one play per run,
 * the interrupted rule with a clock the test controls, scoping, and the
 * developer tools switch.
 */
import assert from "node:assert/strict";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { ExperimentFileStore, PLAY_STALE_AFTER_MS } from "../dev/experiments.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { playAndWait } from "../shared/test-play.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { registerDevExperimentRoutes, type PlayTurn } from "./dev-experiments.js";

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

/** Two small dev rows, so a play has a known size: 2 rows, no guard sets (guards: false in most tests). */
const ROWS = ["t-one", "t-two"].map((id) =>
  JSON.stringify({
    id,
    input: { question: "What's my council tax balance?", customer: "customer-001" },
    expected_output: { recordTool: "getCouncilTaxBalance" },
    metadata: { status: "active", kind: "record", split: "dev", provenance: { source: "test" } },
  }),
);
const RIGHT =
  "You have £842.50 left to pay on your council tax this year (band C). Your next instalment of £168.50 is due on 1 December 2026.";

type Progress = {
  status: string;
  played: number;
  total: number;
  error?: string;
  result?: { splits: { dev: { rows: number; passed: number } } };
};

/** A promise that is settled from outside, to hold the chat turns back until the test lets them go. */
function deferred() {
  let open: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open: () => open?.() };
}

/** A running app on a temporary installation; `hold()` stops the next chat turns until released. */
async function withApp(
  run: (t: {
    call: (
      method: "GET" | "POST",
      url: string,
      payload?: object,
      token?: string,
    ) => ReturnType<ReturnType<typeof Fastify>["inject"]>;
    app: ReturnType<typeof Fastify>;
    store: ExperimentFileStore;
    clock: { at: string };
    installation: { id: string };
    hold: () => () => void;
    failNext: () => void;
    ids: { id: string; runId: string };
  }) => Promise<void>,
  options: { enabled?: boolean } = {},
) {
  await withTempDir("eunomia-scored-progress-", async (dir) => {
    const clients = join(dir, "clients");
    await mkdir(join(clients, "brookfield", "datasets"), { recursive: true });
    await cp(
      join(CLIENTS_DIR, "brookfield", "instance.json"),
      join(clients, "brookfield", "instance.json"),
    );
    await cp(join(CLIENTS_DIR, "brookfield", "records"), join(clients, "brookfield", "records"), {
      recursive: true,
    });
    await writeFile(
      join(clients, "brookfield", "datasets", "record-turns.jsonl"),
      `${ROWS.join("\n")}\n`,
    );
    let gate: Promise<void> | null = null;
    let broken = false;
    const playTurn: PlayTurn = async () => {
      if (gate) await gate;
      if (broken) throw new Error("the model could not be reached");
      return {
        status: 200,
        body: {
          intent: "record",
          toolCalled: "getCouncilTaxBalance",
          reply: RIGHT,
          classifier: "rule",
          traceId: `t-${Math.random().toString(36).slice(2)}`,
        },
      };
    };
    const clock = { at: "2026-12-09T10:00:00.000Z" };
    const installation = { id: "brookfield" };
    const store = new ExperimentFileStore(join(dir, "files"));
    const app = Fastify();
    let n = 0;
    registerDevExperimentRoutes(app, options.enabled ?? true, {
      conversations: memoryConversations(),
      experiments: store,
      installation: () => installation.id,
      clientsDir: clients,
      playTurn,
      now: () => clock.at,
      newRunId: () => `run-${++n}`,
      code: () => ({ commit: "abc", uncommitted: false }),
    });
    await app.ready();
    const call = (
      method: "GET" | "POST",
      url: string,
      payload?: object,
      token = "demo-customer-001",
    ) =>
      app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(payload ? { payload } : {}),
      });
    try {
      const id =
        options.enabled === false
          ? "x"
          : ((await call("POST", "/v1/dev/experiments", { name: "Progress" })).json().id as string);
      const runId =
        options.enabled === false
          ? "r"
          : ((await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string);
      await run({
        call,
        app,
        store,
        clock,
        installation,
        hold: () => {
          const held = deferred();
          gate = held.promise;
          return () => {
            gate = null;
            held.open();
          };
        },
        failNext: () => {
          broken = true;
        },
        ids: { id, runId },
      });
    } finally {
      await app.close();
    }
  });
}

const progress = async (
  t: { call: (m: "GET", u: string) => Promise<{ json: () => unknown }> },
  ids: { id: string; runId: string },
) =>
  (
    await t.call("GET", `/v1/dev/experiments/${ids.id}/runs/${ids.runId}/progress`)
  ).json() as Progress;

const waitFor = async (check: () => Promise<boolean>) => {
  for (let look = 0; look < 1000; look++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting");
};

test("the play is accepted at once (202) and its progress runs up to done, with the results", async () => {
  await withApp(async (t) => {
    const release = t.hold();
    const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}`;
    const started = await t.call("POST", `${url}/sets`, {
      file: "record-turns.jsonl",
      guards: false,
    });
    assert.equal(started.statusCode, 202, started.body);
    const { startedAt, updatedAt, ...summary } = started.json();
    assert.equal(startedAt, updatedAt);
    assert.deepEqual(summary, {
      status: "running",
      file: "record-turns.jsonl",
      played: 0,
      total: 2,
    });
    // Held back mid-play: still running, nothing played yet.
    assert.deepEqual(
      (({ status, played, total }) => ({ status, played, total }))(await progress(t, t.ids)),
      { status: "running", played: 0, total: 2 },
    );
    release();
    await waitFor(async () => (await progress(t, t.ids)).status === "done");
    const done = await progress(t, t.ids);
    assert.deepEqual([done.played, done.total], [2, 2]);
    assert.deepEqual(done.result?.splits.dev, { rows: 2, passed: 2 });
  });
});

test("progress counts the guard sets' rows beside the dataset's own", async () => {
  await withApp(async (t) => {
    const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}`;
    const started = await t.call("POST", `${url}/sets`, { file: "record-turns.jsonl" });
    // Only the one set exists in this installation's folder, so nothing is played beside it.
    assert.equal(started.json().total, 2);
    await waitFor(async () => (await progress(t, t.ids)).status === "done");
  });
});

test("a second play while one is running is refused with 409, and allowed once it is done", async () => {
  await withApp(async (t) => {
    const release = t.hold();
    const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}/sets`;
    const body = { file: "record-turns.jsonl", guards: false };
    assert.equal((await t.call("POST", url, body)).statusCode, 202);
    const second = await t.call("POST", url, body);
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, "a play is already running on this run");
    release();
    await waitFor(async () => (await progress(t, t.ids)).status === "done");
    assert.equal((await t.call("POST", url, body)).statusCode, 202);
    await waitFor(async () => (await progress(t, t.ids)).status === "done");
  });
});

test("a play that cannot finish is recorded as failed, with a plain sentence (details only in the log)", async () => {
  await withApp(async (t) => {
    t.failNext();
    const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}`;
    assert.equal(
      (await t.call("POST", `${url}/sets`, { file: "record-turns.jsonl", guards: false }))
        .statusCode,
      202,
    );
    await waitFor(async () => (await progress(t, t.ids)).status === "failed");
    assert.equal(
      (await progress(t, t.ids)).error,
      "The play stopped because of an error on the server. The server log has the details.",
    );
  });
});

test("a play that stops being updated reads as interrupted, and the run can be played again", async () => {
  await withApp(async (t) => {
    // The state a restart leaves behind: recorded as running, and nothing has touched it since.
    const run = await t.store.getRun("brookfield", t.ids.id, t.ids.runId);
    assert.ok(run);
    await t.store.claimPlay("brookfield", t.ids.id, t.ids.runId, {
      file: "record-turns.jsonl",
      status: "running",
      startedAt: t.clock.at,
      updatedAt: t.clock.at,
      played: 1,
      total: 2,
    });
    const started = Date.parse(t.clock.at);
    const at = (ms: number) => new Date(started + ms).toISOString();
    // Just inside the limit it is still running; just past it, interrupted.
    t.clock.at = at(PLAY_STALE_AFTER_MS);
    assert.equal((await progress(t, t.ids)).status, "running");
    t.clock.at = at(PLAY_STALE_AFTER_MS + 1);
    const read = await progress(t, t.ids);
    assert.deepEqual([read.status, read.played, read.total], ["interrupted", 1, 2]);
    // An interrupted run is not "busy": a new play starts.
    await playAndWait(t.app, t.ids.id, t.ids.runId, {
      file: "record-turns.jsonl",
      guards: false,
    });
    assert.equal((await progress(t, t.ids)).status, "done");
  });
});

test("progress is scoped to the installation, signed-in only, and unknown runs are refused", async () => {
  await withApp(async (t) => {
    const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}`;
    await playAndWait(t.app, t.ids.id, t.ids.runId, { file: "record-turns.jsonl", guards: false });
    // Another installation does not see this installation's experiment, as with its neighbours.
    t.installation.id = "eunomia";
    assert.equal((await t.call("GET", `${url}/progress`)).statusCode, 404);
    assert.equal(
      (await t.call("POST", `${url}/sets`, { file: "record-turns.jsonl" })).statusCode,
      404,
    );
    t.installation.id = "brookfield";
    assert.equal((await t.call("GET", `${url}/progress`)).statusCode, 200);
    assert.equal(
      (await t.call("GET", `/v1/dev/experiments/${t.ids.id}/runs/run-99/progress`)).statusCode,
      404,
    );
    assert.equal((await t.call("GET", `/v1/dev/experiments/nope/runs/r/progress`)).statusCode, 404);
    // Not signed in.
    const anonymous = await t.app.inject({ method: "GET", url: `${url}/progress` });
    assert.equal(anonymous.statusCode, 401);
  });
});

test("a run nothing was played into has no progress to show", async () => {
  await withApp(async (t) => {
    const response = await t.call(
      "GET",
      `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}/progress`,
    );
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error, "no play has been started on this run");
  });
});

test("where developer tools are off, the play and its progress are not found", async () => {
  await withApp(
    async (t) => {
      const url = `/v1/dev/experiments/${t.ids.id}/runs/${t.ids.runId}`;
      assert.equal((await t.call("GET", `${url}/progress`)).statusCode, 404);
      assert.equal(
        (await t.call("POST", `${url}/sets`, { file: "record-turns.jsonl" })).statusCode,
        404,
      );
    },
    { enabled: false },
  );
});
