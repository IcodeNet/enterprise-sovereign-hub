/**
 * Unit tests for the Playwright warm-up (`global-setup.ts`), run by `pnpm test`
 * with Node's own test runner. They cover its scan of the web app's API routes
 * (issue #133, "warm-up setup follows Next's route rules") and the error it
 * gives when the web app is not running (PR #148): the message names the route
 * it tried and the server's address, and keeps fetch's own error as its cause;
 * and that every project's web app is warmed, not only the first one's (PR #153). The name ends in `.unit.ts`, not `.test.ts`,
 * because Playwright would otherwise collect it as a browser test from this
 * folder.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { FullConfig } from "@playwright/test";
import globalSetup, {
  ROUTE_FILE_EXTENSIONS,
  apiRoutePaths,
  baseURLsToWarm,
} from "./global-setup.ts";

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

/** A local port with nothing listening: bound by the system, then let go. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.ok(address && typeof address === "object");
  return address.port;
}

test("a web app that is down gives an error naming the route and the server", async (t) => {
  const root = routeTree(["apps/web/app/api/approvals/[id]/route.ts"]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseURL = `http://127.0.0.1:${await freePort()}`;
  const config = {
    configFile: join(root, "playwright.config.ts"),
    projects: [{ use: { baseURL } }],
  } as unknown as FullConfig;

  await assert.rejects(globalSetup(config), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(
      error.message,
      `Warming /api/approvals/warm-up failed: no answer from the web app at ${baseURL}.`,
    );
    // The original error from fetch is kept, so its own detail is not lost.
    assert.ok(error.cause instanceof Error);
    assert.equal(error.cause.message, "fetch failed");
    return true;
  });
});

/** A local web server that answers OPTIONS with 204 and records each path asked. */
async function recordingServer(t: test.TestContext): Promise<{ url: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createHttpServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}`, asked };
}

test("every project's web app is warmed, each address once", async (t) => {
  const root = routeTree([
    "apps/web/app/api/goal/route.ts",
    "apps/web/app/api/dev/policy/route.ts",
  ]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = await recordingServer(t);
  const second = await recordingServer(t);
  const config = {
    configFile: join(root, "playwright.config.ts"),
    // Two projects share the first web app; a third opens a second one (developer tools off).
    projects: [
      { use: { baseURL: first.url } },
      { use: { baseURL: first.url } },
      { use: { baseURL: second.url } },
    ],
  } as unknown as FullConfig;

  await globalSetup(config);

  const expected = ["OPTIONS /api/dev/policy", "OPTIONS /api/goal"];
  assert.deepEqual(first.asked, expected, "the first web app, warmed once");
  assert.deepEqual(second.asked, expected, "the second web app was not warmed");
});

/** A project with only its base address, as baseURLsToWarm reads it. */
function project(baseURL?: string): { use: { baseURL?: string } } {
  return { use: { baseURL } };
}

test("baseURLsToWarm keeps each address once and refuses a project without one", () => {
  assert.deepEqual(
    baseURLsToWarm({
      projects: [project("http://a"), project("http://b"), project("http://a")],
    } as unknown as FullConfig),
    ["http://a", "http://b"],
  );
  assert.throws(
    () => baseURLsToWarm({ projects: [project("http://a"), project()] } as unknown as FullConfig),
    /needs use.baseURL on every project/,
  );
});
