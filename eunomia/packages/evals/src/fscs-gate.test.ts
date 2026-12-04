import assert from "node:assert/strict";
import test from "node:test";
import { checkEveryModel, modelReportDir } from "./fscs-gate.js";

test("each model's report gets its own folder, so the gate never mistakes one model for another's history", () => {
  assert.equal(modelReportDir("/runs/r1", "qwen3.5:latest"), "/runs/r1/qwen3.5-latest");
  assert.notEqual(
    modelReportDir("/runs/r1", "mistral:latest"),
    modelReportDir("/runs/r1", "gemma4:12b"),
  );
});

test("the gate checks every model and blocks if any one model is blocked", () => {
  const checked: string[] = [];
  const fakeCheck = (dir: string) => {
    checked.push(dir);
    return { blocked: dir.endsWith("mistral-latest"), output: "" };
  };
  const verdict = checkEveryModel(
    "/runs/r1",
    ["qwen3.5:latest", "mistral:latest", "gemma4:12b"],
    fakeCheck,
  );
  assert.equal(checked.length, 3);
  assert.equal(verdict.blocked, true);
  assert.deepEqual(verdict.blockedModels, ["mistral:latest"]);
});

test("the gate passes only when no model is blocked", () => {
  const verdict = checkEveryModel("/runs/r1", ["a", "b"], () => ({ blocked: false, output: "" }));
  assert.equal(verdict.blocked, false);
});
