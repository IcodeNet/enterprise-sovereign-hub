/**
 * Unit tests for the warm-up's route scan (issue #133), run by `pnpm test`
 * with Node's own test runner. The name ends in `.unit.ts`, not `.test.ts`,
 * because Playwright would otherwise collect it as a browser test from this
 * folder.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ROUTE_FILE_EXTENSIONS, apiRoutePaths } from "./global-setup.ts";

const WEB_APP = fileURLToPath(new URL("../../apps/web/", import.meta.url));

/** Builds a folder tree from relative file paths and returns its root. */
function routeTree(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "eunomia-warm-up-"));
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

test("apiRoutePaths follows Next's App Router folder rules", (t) => {
  const root = routeTree([
    "goal/route.ts",
    "auth/sign-in/route.ts",
    "legacy/route.js",
    "(admin)/users/route.ts",
    "@slot/panel/route.ts",
    "traces/[traceId]/route.ts",
    "files/[...path]/route.ts",
    "%5Fhidden/route.ts",
    "_lib/route.ts",
    "_lib/forward.ts",
    "scripts/route.mjs",
    "goal/route.test.ts",
  ]);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.deepEqual(apiRoutePaths(root), [
    "/api/_hidden",
    "/api/auth/sign-in",
    "/api/files/warm-up",
    "/api/goal",
    "/api/legacy",
    "/api/panel",
    "/api/traces/warm-up",
    "/api/users",
  ]);
});

test("the route file endings match the ones Next uses for this app", async () => {
  const requireFromWeb = createRequire(join(WEB_APP, "package.json"));
  const { defaultConfig } = requireFromWeb("next/dist/server/config-shared");
  assert.deepEqual(ROUTE_FILE_EXTENSIONS, defaultConfig.pageExtensions);

  const { default: nextConfig } = await import(join(WEB_APP, "next.config.mjs"));
  assert.equal(
    nextConfig.pageExtensions,
    undefined,
    "next.config.mjs sets pageExtensions: use the same list in global-setup.ts",
  );
});
