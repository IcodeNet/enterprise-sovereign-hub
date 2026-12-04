/**
 * Design review section 1: each stage has its own context type, and a
 * pipeline is built with .andThen(step), which only accepts a step whose input
 * is what the previous steps produced. A wrong order does not compile.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { pipeline, runPipeline, type TypedStep } from "./index.js";

type Base = { message: string };
type Classified = Base & { intent: string };
type Allowed = Classified & { allowed: boolean };
type Deps = Record<string, never>;

const classify: TypedStep<Base, Classified, Deps, string> = {
  id: "classify",
  run: async (ctx) => ({ kind: "continue", ctx: { ...ctx, intent: "balance" } }),
};
const policy: TypedStep<Classified, Allowed, Deps, string> = {
  id: "policy",
  run: async (ctx) => ({ kind: "continue", ctx: { ...ctx, allowed: true } }),
};
const tool: TypedStep<Allowed, Allowed, Deps, string> = {
  id: "tool",
  run: async (ctx) => ({ kind: "halt", reason: "served", reply: `${ctx.intent} ok` }),
};

test("a typed pipeline in the right order runs like any other", async () => {
  const steps = pipeline<Base, Deps, string>()
    .andThen(classify)
    .andThen(policy)
    .andThen(tool)
    .steps();
  assert.deepEqual(
    steps.map((step) => step.id),
    ["classify", "policy", "tool"],
  );
  const outcome = await runPipeline(steps, { message: "hi" }, {}, { onFailure: () => "safe" });
  assert.equal(outcome.kind === "halted" && outcome.reply, "balance ok");
});

test("duplicate step ids are still rejected", () => {
  assert.throws(
    () =>
      pipeline<Base, Deps, string>()
        .andThen(classify)
        .andThen(policy)
        .andThen(policy as never)
        .steps(),
    /duplicate step id "policy"/,
  );
});

// A step that needs the policy decision cannot come before the policy step.
// @ts-expect-error tool needs Allowed, but only Classified is available here
pipeline<Base, Deps, string>().andThen(classify).andThen(tool);
// Nor can policy run before classification.
// @ts-expect-error policy needs Classified, but only Base is available here
pipeline<Base, Deps, string>().andThen(policy);
