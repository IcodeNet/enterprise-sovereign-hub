import assert from "node:assert/strict";
import test from "node:test";
import { ROUTES } from "./api";

/**
 * Plan 0003, step 1a: these calls go through the web server's own routes
 * (`/api/...`), never straight from the browser to the API's address.
 */
test("goal, models, profiles, installation, feedback and write confirmation use /api/ paths", () => {
  const sameOrigin = [
    ROUTES.goal,
    ROUTES.models,
    ROUTES.profiles,
    ROUTES.installation,
    ROUTES.feedback,
    ROUTES.writeConfirm("6f1d3c1e-8a7b-4c55-9a39-2f9d2c1b7e01"),
  ];
  for (const path of sameOrigin) assert.ok(path.startsWith("/api/"), path);
  assert.equal(
    ROUTES.writeConfirm("a/b"),
    "/api/writes/a%2Fb/confirm",
    "the id is encoded so it cannot change the path",
  );
});

/**
 * Plan 0003, step 1c: the developer tools go through `/api/dev/...` too, so no
 * route in ROUTES points at the API's own address any more.
 */
test("every route, the developer tools included, is a /api/ path", () => {
  const ids = ["exp-1", "run-1"] as const;
  const all = Object.values(ROUTES).map((route) =>
    typeof route === "function" ? route(ids[0], ids[1]) : route,
  );
  for (const path of all) assert.ok(path.startsWith("/api/"), path);
  assert.ok(ROUTES.devQuestions.startsWith("/api/dev/"));
});

test("developer-tool routes built from ids encode them", () => {
  assert.equal(ROUTES.devExperiment("exp-1"), "/api/dev/experiments/exp-1");
  assert.equal(ROUTES.devRuns("exp-1"), "/api/dev/experiments/exp-1/runs");
  assert.equal(ROUTES.devRunTurns("exp-1", "run-1"), "/api/dev/experiments/exp-1/runs/run-1/turns");
  assert.equal(ROUTES.devRunSets("exp-1", "run-1"), "/api/dev/experiments/exp-1/runs/run-1/sets");
  assert.equal(
    ROUTES.devRunProgress("exp-1", "run-1"),
    "/api/dev/experiments/exp-1/runs/run-1/progress",
  );
  assert.equal(ROUTES.devRuns("a/b"), "/api/dev/experiments/a%2Fb/runs");
  assert.equal(ROUTES.devRowsActivate, "/api/dev/rows/activate");
  assert.equal(ROUTES.devFailureKindsAssign, "/api/dev/failure-kinds/assign");
});
