/**
 * Design review section 1: steps return their records (timings, model calls)
 * instead of editing shared state; the runner collects them in order, also
 * from the step that halts, and a failed turn still has every record so far.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { runPipeline, type Step } from "./index.js";

type Ctx = { n: number };
type Rec = { step: string };

const recording = (id: string): Step<Ctx, object, string, Rec> => ({
  id,
  run: async (ctx) => ({ kind: "continue", ctx: { n: ctx.n + 1 }, records: [{ step: id }] }),
});

test("records from every step are collected in order, including the halting step", async () => {
  const halts: Step<Ctx, object, string, Rec> = {
    id: "serve",
    run: async () => ({
      kind: "halt",
      reason: "served",
      reply: "ok",
      records: [{ step: "serve" }],
    }),
  };
  const input: Ctx = { n: 0 };
  const outcome = await runPipeline(
    [recording("a"), recording("b"), halts],
    input,
    {},
    {
      onFailure: () => "safe",
    },
  );
  assert.deepEqual(outcome.records, [{ step: "a" }, { step: "b" }, { step: "serve" }]);
  assert.deepEqual(input, { n: 0 }, "the starting context was never changed");
});

test("a failing step still leaves the records gathered before it", async () => {
  const broken: Step<Ctx, object, string, Rec> = {
    id: "boom",
    run: async () => {
      throw new Error("boom");
    },
  };
  let seenByFailure: readonly Rec[] = [];
  const outcome = await runPipeline(
    [recording("a"), broken],
    { n: 0 },
    {},
    {
      onFailure: (_id, _error, _ctx, records) => {
        seenByFailure = records;
        return "safe";
      },
    },
  );
  assert.equal(outcome.kind, "failed");
  assert.deepEqual(outcome.records, [{ step: "a" }]);
  assert.deepEqual(seenByFailure, [{ step: "a" }]);
});
