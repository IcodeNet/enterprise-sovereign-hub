import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { errorAnalysis, FailureKindStore, kindId } from "../dev/failure-kinds.js";
import { LabelFileStore, labelledRow, type Verdict } from "../dev/labels.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { registerDevErrorAnalysisRoutes } from "./dev-error-analysis.js";

const label = (traceId: string, verdict: Verdict, note: string, labeller = "ana") =>
  labelledRow(
    {
      traceId,
      question: `question for ${traceId}`,
      reply: "a reply",
      intent: "faq",
      toolCalled: null,
      card: null,
      at: "2026-11-22T10:00:00.000Z",
      context: null,
    },
    "customer-001",
    { verdict, note, labeller, set: "s" },
    "eunomia",
    "2026-11-22T10:05:00.000Z",
  );

test("only notes on turns that went wrong are analysed; kinds are counted by verdict, most first", () => {
  const labels = [
    label("t1", "partially_answered", "limit asked, no figure shown"),
    label("t2", "wrong", "gave last year's figure"),
    label("t3", "partially_answered", "no figure"),
    label("t4", "answered_fully", "nothing"),
    label("t5", "not_covered", "  "),
  ];
  const kinds = [
    {
      id: "figure-missing",
      name: "Figure missing",
      description: "",
      createdBy: "ana",
      createdAt: "x",
    },
    { id: "stale-figure", name: "Stale figure", description: "", createdBy: "ana", createdAt: "x" },
  ];
  const view = errorAnalysis(labels, {
    kinds,
    assigned: {
      [labels[0]!.id]: "figure-missing",
      [labels[2]!.id]: "figure-missing",
      // A kind that was removed by hand counts as ungrouped, not as a phantom kind.
      [labels[1]!.id]: "gone",
    },
  });
  assert.deepEqual(
    view.notes.map((n) => n.traceId),
    ["t2", "t1", "t3"],
  );
  assert.equal(view.ungrouped, 1);
  assert.deepEqual(
    view.kinds.map((k) => [k.id, k.count, k.byVerdict]),
    [
      ["figure-missing", 2, { partially_answered: 2 }],
      ["stale-figure", 0, {}],
    ],
  );
  assert.equal(kindId("Figure missing!"), "figure-missing");
});

test("a person names a kind and puts a note in it; unknown notes and kinds are refused", async () => {
  await withTempDir("eunomia-failure-kinds-", async (dir) => {
    const labels = new LabelFileStore(dir);
    const row = label("t1", "partially_answered", "limit asked, no figure shown");
    await labels.save("eunomia", "s", row);
    const app = Fastify();
    registerDevErrorAnalysisRoutes(app, true, {
      labels,
      kinds: new FailureKindStore(dir),
      installation: () => "eunomia",
      now: () => "2026-11-22T11:00:00.000Z",
    });
    await app.ready();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { authorization: "Bearer demo-customer-001" },
        ...(payload ? { payload } : {}),
      });
    try {
      const before = (await call("GET", "/v1/dev/error-analysis")).json();
      assert.equal(before.ungrouped, 1);
      assert.equal(before.notes[0].note, "limit asked, no figure shown");

      const made = await call("POST", "/v1/dev/failure-kinds", {
        name: "Figure missing",
        description: "a figure was asked for and none shown",
        createdBy: "ana",
      });
      assert.equal(made.statusCode, 201);
      assert.equal(made.json().id, "figure-missing");
      assert.equal(
        (await call("POST", "/v1/dev/failure-kinds", { name: "figure missing" })).statusCode,
        409,
      );

      const assigned = await call("POST", "/v1/dev/failure-kinds/assign", {
        labelId: row.id,
        kind: "figure-missing",
      });
      assert.equal(assigned.statusCode, 200);
      assert.equal(assigned.json().ungrouped, 0);
      assert.equal(assigned.json().kinds[0].count, 1);

      assert.equal(
        (
          await call("POST", "/v1/dev/failure-kinds/assign", {
            labelId: "label-nobody",
            kind: "figure-missing",
          })
        ).statusCode,
        404,
      );
      assert.equal(
        (
          await call("POST", "/v1/dev/failure-kinds/assign", {
            labelId: row.id,
            kind: "never-made",
          })
        ).statusCode,
        404,
      );
      // Taken out again: ungrouped.
      const out = await call("POST", "/v1/dev/failure-kinds/assign", {
        labelId: row.id,
        kind: null,
      });
      assert.equal(out.json().ungrouped, 1);
    } finally {
      await app.close();
    }
  });
});

test("error analysis is not served where developer tools are off", async () => {
  const app = Fastify();
  registerDevErrorAnalysisRoutes(app, false);
  await app.ready();
  const response = await app.inject({
    method: "GET",
    url: "/v1/dev/error-analysis",
    headers: { authorization: "Bearer demo-customer-001" },
  });
  assert.equal(response.statusCode, 404);
  await app.close();
});
