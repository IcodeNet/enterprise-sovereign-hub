import assert from "node:assert/strict";
import test from "node:test";
import { verifyAll, type Verifier } from "./index.js";

type Evidence = string[];

const passes: Verifier<Evidence> = {
  id: "always-passes",
  kind: "deterministic",
  check: async () => ({ passed: true, category: "none", reason: "ok" }),
};
const figuresInEvidence: Verifier<Evidence> = {
  id: "figures-in-evidence",
  kind: "deterministic",
  check: async (reply, evidence) =>
    evidence.some((value) => reply.includes(value))
      ? { passed: true, category: "none", reason: "figure found" }
      : { passed: false, category: "ungrounded_number", reason: "no evidence figure in reply" },
};
const crashes: Verifier<Evidence> = {
  id: "judge",
  kind: "llm-judge",
  check: async () => {
    throw new Error("judge model timed out");
  },
};

test("a reply passes only when every verifier passes", async () => {
  const result = await verifyAll([passes, figuresInEvidence], "You have £120,000.00", [
    "£120,000.00",
  ]);
  assert.equal(result.passed, true);
  assert.equal(result.verdicts.length, 2);
});

test("one failing verifier fails the reply, and its verdict says why", async () => {
  const result = await verifyAll([passes, figuresInEvidence], "You have £85,000", ["£120,000.00"]);
  assert.equal(result.passed, false);
  assert.deepEqual(
    result.verdicts.find((v) => v.verifierId === "figures-in-evidence"),
    {
      verifierId: "figures-in-evidence",
      kind: "deterministic",
      passed: false,
      category: "ungrounded_number",
      reason: "no evidence figure in reply",
    },
  );
});

test("a verifier that crashes counts as a failure, never as a pass (fail closed)", async () => {
  const result = await verifyAll([passes, crashes], "any reply", []);
  assert.equal(result.passed, false);
  const verdict = result.verdicts.find((v) => v.verifierId === "judge");
  assert.equal(verdict?.category, "verifier_error");
  assert.match(verdict?.reason ?? "", /judge model timed out/);
});

test("no verifiers configured is a failure: a check that checks nothing must not pass", async () => {
  const result = await verifyAll([], "any reply", []);
  assert.equal(result.passed, false);
});
