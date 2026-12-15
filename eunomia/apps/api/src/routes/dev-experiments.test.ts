import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { compareRuns, ExperimentFileStore, experimentId, type Run } from "../dev/experiments.js";
import { LabelFileStore, labelledRow } from "../dev/labels.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import type { TurnVersions } from "../trace/versions.js";
import { registerDevExperimentRoutes } from "./dev-experiments.js";

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

const v1: TurnVersions = {
  composePrompt: "c1",
  classifyPrompt: "k1",
  data: "d1",
  verifierSet: "1",
  ruleSets: "R1 r1, R2 r2, R3 r3, R5 r5, R7 r7, R8 r8",
  release: "dev",
};

const turn = (traceId: string, reply: string, intent = "faq") => ({
  at: "2026-11-06T10:00:00.000Z",
  traceId,
  userMessage: "What's the FSCS limit?",
  reply,
  intent,
  toolCalled: intent === "faq" ? "searchFaq" : "getFscsCoverage",
  card: null,
});

test("an experiment id is the day and the name; two runs compare question by question, naming version changes", () => {
  assert.equal(
    experimentId("FSCS limit fix!", "2026-11-06T10:00:00Z"),
    "2026-11-06-fscs-limit-fix",
  );
  const base = { experimentId: "e", startedAt: "2026-11-06T10:00:00Z", versions: v1 };
  const before: Run = {
    ...base,
    runId: "run-a",
    turns: [
      {
        ...turn("t1", "up to a scheme limit"),
        question: "What's the FSCS limit?",
        card: null,
        context: null,
        turnIndex: 0,
        set: "s",
        scenarioId: "q1",
      },
    ],
  };
  const after: Run = {
    ...base,
    runId: "run-b",
    versions: { ...v1, classifyPrompt: "k2" },
    turns: [
      {
        ...turn("t2", "up to £120,000.00", "coverage"),
        question: "What's the FSCS limit?",
        card: null,
        context: null,
        turnIndex: 0,
        set: "s",
        scenarioId: "q1",
      },
    ],
  };
  const compared = compareRuns(before, after);
  assert.equal(compared.comparable, false);
  assert.deepEqual(compared.differences, ["classifyPrompt: k1 -> k2"]);
  assert.deepEqual(compared.turns[0]?.changed, ["intent", "tool", "reply"]);
  assert.deepEqual(compared.unknown, []);
  // A changed reply-check version is a difference like any other.
  const checksBumped = compareRuns(before, { ...before, versions: { ...v1, verifierSet: "2" } });
  assert.deepEqual(checksBumped.differences, ["verifierSet: 1 -> 2"]);
  assert.equal(checksBumped.comparable, false);
});

test("a run saved before the rule-set fingerprints were recorded: unknown, not a difference", () => {
  // As a run saved before 14 December 2026 reads back from its file: no ruleSets.
  const { ruleSets: _dropped, ...older } = v1;
  const base = { experimentId: "e", startedAt: "2026-11-06T10:00:00Z", turns: [] };
  const old: Run = { ...base, runId: "run-old", versions: older };
  const now: Run = { ...base, runId: "run-new", versions: v1 };
  const forward = compareRuns(old, now);
  assert.equal(forward.comparable, true);
  assert.deepEqual(forward.differences, []);
  assert.deepEqual(forward.unknown, ["ruleSets: not recorded on the earlier run"]);
  // A changed rule set on two runs that both record it is a difference, named.
  const changed = compareRuns(now, {
    ...now,
    versions: { ...v1, ruleSets: v1.ruleSets.replace("R7 r7", "R7 r7b") },
  });
  assert.equal(changed.differences.length, 1);
  assert.match(changed.differences[0] ?? "", /^ruleSets: .*R7 r7,.* -> .*R7 r7b,/);
});

test("a run saved before verifierSet was recorded compares with a new one: unknown, not a difference", () => {
  // As a run saved before 13 December 2026 reads back from its file: no verifierSet.
  const { verifierSet: _dropped, ...older } = v1;
  const base = { experimentId: "e", startedAt: "2026-11-06T10:00:00Z", turns: [] };
  const old: Run = { ...base, runId: "run-old", versions: older };
  const now: Run = { ...base, runId: "run-new", versions: v1 };
  const forward = compareRuns(old, now);
  assert.equal(forward.comparable, true);
  assert.deepEqual(forward.differences, []);
  assert.deepEqual(forward.unknown, ["verifierSet: not recorded on the earlier run"]);
  assert.deepEqual(compareRuns(now, old).unknown, ["verifierSet: not recorded on the later run"]);
  assert.deepEqual(compareRuns(old, old).unknown, ["verifierSet: not recorded on either run"]);
  // Any other version that differs still makes the runs incomparable.
  const dataChanged = compareRuns(old, { ...now, versions: { ...v1, data: "d2" } });
  assert.equal(dataChanged.comparable, false);
  assert.deepEqual(dataChanged.differences, ["data: d1 -> d2"]);
});

test("start an experiment, attach played turns to two runs, read them back compared", async () => {
  await withTempDir("eunomia-experiments-", async (dir) => {
    const conversations = memoryConversations();
    await conversations.appendTurn("c1", "customer-001", turn("trace-1", "up to a scheme limit"));
    await conversations.appendTurn(
      "c2",
      "customer-001",
      turn("trace-2", "up to £120,000.00", "coverage"),
    );
    await conversations.appendTurn("c3", "customer-001", turn("trace-3", "up to a scheme limit"));
    let clock = 0;
    const labels = new LabelFileStore(dir);
    const app = Fastify();
    registerDevExperimentRoutes(app, true, {
      conversations,
      experiments: new ExperimentFileStore(dir),
      labels,
      installation: () => "eunomia",
      now: () => `2026-11-06T10:00:0${clock++}.000Z`,
      versions: () => v1,
      newRunId: (() => {
        let n = 0;
        return () => `run-${++n}`;
      })(),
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
      const started = await call("POST", "/v1/dev/experiments", {
        name: "FSCS limit fix",
        testing: "limit answered from the rule",
      });
      assert.equal(started.statusCode, 201);
      const id = started.json().id as string;
      assert.equal(id, "2026-11-06-fscs-limit-fix");
      // The same name the same day is refused, not overwritten.
      assert.equal(
        (await call("POST", "/v1/dev/experiments", { name: "FSCS limit fix" })).statusCode,
        409,
      );

      const first = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json()
        .runId as string;
      await call("POST", `/v1/dev/experiments/${id}/runs/${first}/turns`, {
        traceId: "trace-1",
        set: "s",
        scenarioId: "q1",
      });
      const again = (
        await call("POST", `/v1/dev/experiments/${id}/runs`, { replays: first })
      ).json().runId as string;
      await call("POST", `/v1/dev/experiments/${id}/runs/${again}/turns`, {
        traceId: "trace-2",
        set: "s",
        scenarioId: "q1",
      });
      // Another customer's turn cannot be attached.
      assert.equal(
        (
          await call(
            "POST",
            `/v1/dev/experiments/${id}/runs/${again}/turns`,
            { traceId: "trace-1" },
            "demo-customer-002",
          )
        ).statusCode,
        404,
      );

      const read = (await call("GET", `/v1/dev/experiments/${id}`)).json();
      assert.deepEqual(
        read.runs.map((r: Run) => [r.runId, r.turns.length]),
        [
          ["run-1", 1],
          ["run-2", 1],
        ],
      );
      assert.equal(read.comparisons[0].before, "run-1");
      assert.equal(read.comparisons[0].comparable, true);
      assert.deepEqual(read.comparisons[0].turns[0].changed, ["intent", "tool", "reply"]);
      assert.equal((await call("GET", "/v1/dev/experiments")).json().experiments.length, 1);

      // Step 8: a label on run 1's turn is that run's expected value; run 2's reply changed, so it needs a label.
      await labels.save(
        "eunomia",
        "s",
        labelledRow(
          {
            ...turn("trace-1", "up to a scheme limit"),
            question: "What's the FSCS limit?",
            context: null,
          },
          "customer-001",
          { verdict: "partially_answered", note: "no figure", labeller: "ana" },
          "eunomia",
          "2026-11-06T10:05:00.000Z",
        ),
      );
      const labelled = (await call("GET", `/v1/dev/experiments/${id}`)).json();
      assert.equal(labelled.expected[0].turns[0].expected.verdict, "partially_answered");
      assert.equal(labelled.expected[0].turns[0].expected.carried, false);
      assert.deepEqual(labelled.expected[1].turns[0].expected, {
        state: "needs-label",
        reason: "reply-changed",
      });
      assert.deepEqual(labelled.labelComparisons[0].outcomes["needs-label"], 1);
      // A third run shows the first reply again, word for word: run 1's label is carried to it.
      const third = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json()
        .runId as string;
      await call("POST", `/v1/dev/experiments/${id}/runs/${third}/turns`, {
        traceId: "trace-3",
        set: "s",
        scenarioId: "q1",
      });
      const carried = (await call("GET", `/v1/dev/experiments/${id}`)).json().expected[2];
      assert.deepEqual(carried.turns[0].expected, {
        state: "labelled",
        verdict: "partially_answered",
        labellers: ["ana"],
        carried: true,
        from: "trace-1",
      });
    } finally {
      await app.close();
    }
  });
});

test("experiments are not served where developer tools are off", async () => {
  const app = Fastify();
  registerDevExperimentRoutes(app, false, { conversations: memoryConversations() });
  await app.ready();
  const response = await app.inject({
    method: "GET",
    url: "/v1/dev/experiments",
    headers: { authorization: "Bearer demo-customer-001" },
  });
  assert.equal(response.statusCode, 404);
  await app.close();
});
