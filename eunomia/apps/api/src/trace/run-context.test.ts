import assert from "node:assert/strict";
import test from "node:test";
import { gitCommit, turnContext } from "./run-context.js";
import { turnVersions } from "./versions.js";

test("a turn's context names the model that answered, the classifier, the versions and the code", () => {
  const online = turnContext({
    modelMode: { used: "online", model: "gpt-6-luna", fallbackReason: null },
    classifier: "rule",
    installation: "eunomia",
  });
  assert.deepEqual(
    [online.mode, online.model, online.classifier, online.installation],
    ["online", "gpt-6-luna", "rule", "eunomia"],
  );
  assert.deepEqual(online.versions, turnVersions());
  // A live model that fell back is recorded as the offline answer it was, with the reason.
  const fellBack = turnContext({
    modelMode: { used: "offline", model: "gpt-6-luna", fallbackReason: "reply_not_grounded" },
    classifier: "rule+follow-up",
    installation: "eunomia",
  });
  assert.deepEqual(
    [fellBack.mode, fellBack.model, fellBack.fallbackReason],
    ["offline", null, "reply_not_grounded"],
  );
  assert.equal(gitCommit({ EUNOMIA_GIT_COMMIT: "deadbeef" }), "deadbeef");
});
