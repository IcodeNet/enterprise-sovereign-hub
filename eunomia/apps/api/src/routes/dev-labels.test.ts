import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Fastify from "fastify";
import { withTempDir } from "../shared/test-temp-dir.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import {
  labelledRow,
  LabelFileStore,
  labelFileName,
  readiness,
  type LabelledRow,
} from "../dev/labels.js";
import { registerDevLabelRoutes } from "./dev-labels.js";

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

const limitTurn = {
  at: "2026-11-06T10:35:00.000Z",
  traceId: "trace-limit",
  userMessage: "What's the FSCS limit?",
  reply: "Eligible deposits are protected up to a scheme limit per banking group, per customer.",
  intent: "faq",
  toolCalled: "searchFaq",
  card: {
    title: "FAQ matches",
    rows: [{ label: "What is depositor protection?", value: "Up to a scheme limit." }],
  },
};

async function appWith(enabled: boolean, clientsDir: string) {
  const conversations = memoryConversations();
  await conversations.appendTurn("conv-1", "customer-001", limitTurn);
  const app = Fastify();
  registerDevLabelRoutes(app, enabled, {
    conversations,
    labels: new LabelFileStore(clientsDir),
    installation: () => "eunomia",
    now: () => "2026-11-06T11:00:00.000Z",
  });
  await app.ready();
  return app;
}

const post = (
  app: Awaited<ReturnType<typeof appWith>>,
  payload: object,
  token = "demo-customer-001",
) =>
  app.inject({
    method: "POST",
    url: "/v1/dev/labels",
    headers: { authorization: `Bearer ${token}` },
    payload,
  });

const rowsIn = async (path: string) =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LabelledRow);

test("a played turn is labelled from the server's own record, one row per labeller, in the installation's folder", async () => {
  await withTempDir("eunomia-labels-", async (dir) => {
    const app = await appWith(true, dir);
    try {
      const first = await post(app, {
        traceId: "trace-limit",
        verdict: "partially_answered",
        note: "limit asked, no figure shown",
        expectedValue: "£120,000",
        labeller: "owner",
        set: "routing-intent.jsonl",
      });
      assert.equal(first.statusCode, 200);
      assert.deepEqual(first.json(), {
        labelled: true,
        id: "label-trace-limit-owner",
        replaced: false,
        file: "eunomia/labels/routing-intent.labelled.jsonl",
      });
      // A second person's label stays beside the first; the owner relabelling replaces only their own.
      await post(app, {
        traceId: "trace-limit",
        verdict: "wrong",
        labeller: "reviewer",
        set: "routing-intent.jsonl",
      });
      const again = await post(app, {
        traceId: "trace-limit",
        verdict: "partially_answered",
        note: "the FAQ passage names no figure",
        labeller: "owner",
        set: "routing-intent.jsonl",
      });
      assert.equal(again.json().replaced, true);
      const rows = await rowsIn(`${dir}/eunomia/labels/${labelFileName("routing-intent.jsonl")}`);
      assert.deepEqual(
        rows.map((r) => [
          r.metadata.provenance.addedBy,
          r.expected_output.verdict,
          r.expected_output.note,
        ]),
        [
          ["reviewer", "wrong", ""],
          ["owner", "partially_answered", "the FAQ passage names no figure"],
        ],
      );
      // Turns stored before the context was recorded say so: null, never a guess.
      assert.equal(rows[1]?.context, null);
      // What was on screen comes from the store, card included, never from the browser.
      assert.equal(rows[1]?.input.question, "What's the FSCS limit?");
      assert.equal(rows[1]?.observed.card?.title, "FAQ matches");
    } finally {
      await app.close();
    }
  });
});

test("another customer's turn, an unknown verdict and a closed developer view are refused", async () => {
  await withTempDir("eunomia-labels-refused-", async (dir) => {
    const app = await appWith(true, dir);
    const off = await appWith(false, dir);
    try {
      const label = { traceId: "trace-limit", verdict: "partially_answered" };
      assert.equal((await post(app, label, "demo-customer-002")).statusCode, 404);
      assert.equal((await post(app, { ...label, verdict: "meh" })).statusCode, 400);
      assert.equal((await post(app, { ...label, labeller: "../etc" })).statusCode, 400);
      assert.equal((await post(off, label)).statusCode, 404);
    } finally {
      await app.close();
      await off.close();
    }
  });
});

const seen = (traceId: string) => ({
  traceId,
  question: "q",
  reply: "r",
  intent: "faq",
  toolCalled: null,
  card: null,
  at: "2026-11-06T10:00:00Z",
  context: null,
});

test("readiness: questions labelled per set, the four-class split, and agreement between people", () => {
  const at = "2026-11-06T11:00:00Z";
  const set = { set: "routing-intent.jsonl" };
  const labels = [
    labelledRow(
      seen("t1"),
      "customer-001",
      { verdict: "partially_answered", note: "", labeller: "owner", ...set, scenarioId: "r-1" },
      "eunomia",
      at,
    ),
    labelledRow(
      seen("t1"),
      "customer-001",
      { verdict: "partially_answered", note: "", labeller: "reviewer", ...set, scenarioId: "r-1" },
      "eunomia",
      at,
    ),
    labelledRow(
      seen("t2"),
      "customer-001",
      { verdict: "answered_fully", note: "", labeller: "owner", ...set, scenarioId: "r-2" },
      "eunomia",
      at,
    ),
    labelledRow(
      seen("t2"),
      "customer-001",
      { verdict: "wrong", note: "", labeller: "reviewer", ...set, scenarioId: "r-2" },
      "eunomia",
      at,
    ),
    labelledRow(
      seen("t3"),
      "customer-001",
      { verdict: "answered_fully", note: "", labeller: "owner" },
      "eunomia",
      at,
    ),
  ];
  const view = readiness(
    [
      { source: "routing-intent.jsonl", questions: 37 },
      { source: "tone.jsonl", questions: 93 },
    ],
    labels,
  );
  assert.deepEqual(view.sets, [
    { source: "routing-intent.jsonl", questions: 37, labelled: 2 },
    { source: "tone.jsonl", questions: 93, labelled: 0 },
  ]);
  assert.deepEqual([view.questions, view.labelled], [130, 2]);
  assert.deepEqual(view.split, {
    answered_fully: 1,
    partially_answered: 1,
    not_covered: 0,
    wrong: 0,
    disagreement: 1,
  });
  assert.deepEqual(view.byTwoOrMore, { turns: 2, agree: 1 });
});
