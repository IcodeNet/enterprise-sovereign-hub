import assert from "node:assert/strict";
import test from "node:test";
import {
  definePipeline,
  runPipeline,
  stepsBetween,
  type PipelineOptions,
  type Step,
  type StepRecord,
} from "./index.js";

interface Ctx {
  visited: string[];
}
type Reply = string;
type Deps = { greeting: string };
type TestStep = Step<Ctx, Deps, Reply>;

const visit = (id: string): TestStep => ({
  id,
  run: async (ctx) => ({ kind: "continue", ctx: { visited: [...ctx.visited, id] } }),
});
const halt = (id: string, reason: string): TestStep => ({
  id,
  run: async () => ({ kind: "halt", reason, reply: `halted: ${reason}` }),
});

/** A clock that moves 5 ms per reading, so durations are exact. */
function fakeClock() {
  let now = 1_000;
  return { now: () => (now += 5) };
}

const options = (
  extra: Partial<PipelineOptions<Ctx, Reply>> = {},
): PipelineOptions<Ctx, Reply> => ({
  onFailure: (stepId) => `safe reply after ${stepId} failed`,
  clock: fakeClock(),
  ...extra,
});
const start: Ctx = { visited: [] };
const deps: Deps = { greeting: "hi" };

test("runs every step in order, passing each step's context to the next", async () => {
  const outcome = await runPipeline([visit("a"), visit("b"), visit("c")], start, deps, options());
  assert.equal(outcome.kind, "completed");
  assert.deepEqual(outcome.ctx.visited, ["a", "b", "c"]);
  assert.deepEqual(
    outcome.trail.map((r) => [r.stepId, r.status]),
    [
      ["a", "continued"],
      ["b", "continued"],
      ["c", "continued"],
    ],
  );
});

test("a halt stops the pipeline: later steps never run, and its reply is returned", async () => {
  const outcome = await runPipeline(
    [visit("a"), halt("screen", "blocked"), visit("never")],
    start,
    deps,
    options(),
  );
  assert.equal(outcome.kind, "halted");
  assert.equal(outcome.kind === "halted" && outcome.reply, "halted: blocked");
  assert.deepEqual(outcome.ctx.visited, ["a"]);
  assert.deepEqual(
    outcome.trail.map((r) => r.stepId),
    ["a", "screen"],
  );
});

test("a suspend stops the pipeline and carries the pending action for a reviewer", async () => {
  const approval: TestStep = {
    id: "approval",
    run: async () => ({ kind: "suspend", pendingActionId: "act-1", reply: "needs approval" }),
  };
  const outcome = await runPipeline([approval, visit("never")], start, deps, options());
  assert.equal(outcome.kind, "suspended");
  assert.equal(outcome.kind === "suspended" && outcome.pendingActionId, "act-1");
});

test("a step that throws fails closed: the safe reply is returned and later steps never run", async () => {
  const broken: TestStep = {
    id: "compose",
    run: async () => {
      throw new Error("model down");
    },
  };
  const outcome = await runPipeline([visit("a"), broken, visit("never")], start, deps, options());
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.reply, "safe reply after compose failed");
  assert.equal(outcome.kind === "failed" && (outcome.error as Error).message, "model down");
  assert.equal(outcome.trail.at(-1)?.status, "failed");
});

test("a step that returns something malformed also fails closed", async () => {
  const sloppy = {
    id: "sloppy",
    run: async () => undefined,
  } as unknown as TestStep;
  const outcome = await runPipeline([sloppy, visit("never")], start, deps, options());
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.reply, "safe reply after sloppy failed");
});

test("every step is observed with its duration, for one trace span per step", async () => {
  const started: string[] = [];
  const finished: StepRecord[] = [];
  await runPipeline(
    [visit("a"), halt("b", "stop")],
    start,
    deps,
    options({
      observer: {
        stepStarted: (stepId) => started.push(stepId),
        stepFinished: (record) => finished.push(record),
      },
    }),
  );
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(finished, [
    { stepId: "a", status: "continued", durationMs: 5 },
    { stepId: "b", status: "halted", durationMs: 5, reason: "stop" },
  ]);
});

test("steps receive their dependencies (ports), never import them", async () => {
  let seen = "";
  const usesDeps: TestStep = {
    id: "uses",
    run: async (ctx, d) => {
      seen = d.greeting;
      return { kind: "continue", ctx };
    },
  };
  await runPipeline([usesDeps], start, deps, options());
  assert.equal(seen, "hi");
});

test("a pipeline definition rejects duplicate step ids", () => {
  assert.throws(() => definePipeline([visit("a"), visit("a")]), /duplicate step id "a"/);
});

test("a group of steps can be run on its own, by name", async () => {
  const steps = definePipeline([visit("a"), visit("b"), visit("c"), visit("d")]);
  const group = stepsBetween(steps, "b", "c");
  const outcome = await runPipeline(group, start, deps, options());
  assert.deepEqual(outcome.ctx.visited, ["b", "c"]);
  assert.throws(() => stepsBetween(steps, "b", "zzz"), /unknown step id "zzz"/);
  assert.throws(() => stepsBetween(steps, "c", "b"), /"c" comes after "b"/);
});

test("a turn deadline stops a step that runs too long, even one that ignores the signal", async () => {
  const hangs: TestStep = {
    id: "slow-port",
    run: () => new Promise(() => {}),
  };
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("turn deadline")), 20);
  const outcome = await runPipeline([visit("a"), hangs, visit("never")], start, deps, {
    ...options(),
    signal: controller.signal,
  });
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.kind === "failed" && outcome.stepId, "slow-port");
  assert.equal(outcome.kind === "failed" && (outcome.error as Error).message, "turn deadline");
  assert.deepEqual(outcome.ctx.visited, ["a"]);
});

test("a deadline already passed stops the turn before the next step starts", async () => {
  const controller = new AbortController();
  controller.abort(new Error("turn deadline"));
  const outcome = await runPipeline([visit("a")], start, deps, {
    ...options(),
    signal: controller.signal,
  });
  assert.equal(outcome.kind, "failed");
  assert.deepEqual(outcome.ctx.visited, []);
});

test("aroundStep wraps every step in order with its position, and sees its result", async () => {
  const seen: string[] = [];
  const outcome = await runPipeline(
    [visit("a"), visit("b"), halt("c", "done")],
    { visited: [] },
    { greeting: "hi" },
    options({
      aroundStep: async (step, run) => {
        seen.push(`start ${step.position}:${step.id}`);
        const result = (await run()) as { kind: string };
        seen.push(`end ${step.position}:${step.id}:${result.kind}`);
        return result;
      },
    }),
  );
  assert.equal(outcome.kind, "halted");
  assert.deepEqual(seen, [
    "start 1:a",
    "end 1:a:continue",
    "start 2:b",
    "end 2:b:continue",
    "start 3:c",
    "end 3:c:halt",
  ]);
});

test("a step that throws inside aroundStep still fails closed", async () => {
  const boom: TestStep = {
    id: "boom",
    run: async () => {
      throw new Error("broken");
    },
  };
  const outcome = await runPipeline(
    [boom],
    { visited: [] },
    { greeting: "hi" },
    options({ aroundStep: (_step, run) => run() }),
  );
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.reply, "safe reply after boom failed");
});
