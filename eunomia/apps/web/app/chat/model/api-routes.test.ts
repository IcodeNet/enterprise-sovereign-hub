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
