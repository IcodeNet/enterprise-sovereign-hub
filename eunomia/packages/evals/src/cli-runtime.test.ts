import assert from "node:assert/strict";
import test from "node:test";
import { failIfTrue } from "./cli-runtime.js";

test("failIfTrue does nothing when condition is false", () => {
  assert.doesNotThrow(() => failIfTrue(false));
});
