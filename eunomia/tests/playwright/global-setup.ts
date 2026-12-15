import { readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { FullConfig } from "@playwright/test";

/**
 * Warms the web app's own API routes before the first test (issue #130).
 *
 * The browser tests run against `next dev`, which compiles each route the
 * first time it is asked for. Playwright's webServer check only waits for
 * `/chat`, so every `/api/...` route was still cold when the tests began. On
 * a fresh dev server the first route took about 5 s to compile (it pulls in
 * the shared pass-through code), so a test whose first check depends on a
 * chain of them (the goal button waits for `/api/installation`, then
 * `/api/goal`) ran out of its 5 s before the screen could show anything, and
 * passed only on retry. Paying the compile once here, before any test, moves
 * that cost out of every test's own time limit.
 *
 * Each route is asked with OPTIONS. Next answers OPTIONS itself for a route
 * that does not export it (none here does), after compiling the route, so no
 * route's own code runs: nothing is read, written or sent to the API.
 *
 * Pages are not warmed here. Every test opens `/chat`, and the webServer
 * check in playwright.config.ts already waits for `/chat` to load, which
 * compiles that page before this setup runs. `/` is a page no test visits.
 * If a test starts opening another page first, warm it here too.
 */

/** The web app's API routes, from the folder playwright.config.ts sits in. */
const API_ROUTES_FROM_CONFIG = join("apps", "web", "app", "api");
/**
 * File endings Next treats as a route handler: `route.<ending>` for each of
 * its `pageExtensions`. apps/web/next.config.mjs keeps Next's default list,
 * and the unit test checks both, so a change there shows up here. `.mjs` and
 * `.cjs` are not in it: Next would not serve a `route.mjs`, so nor do we.
 */
export const ROUTE_FILE_EXTENSIONS = ["tsx", "ts", "jsx", "js"];
const ROUTE_FILE_NAMES = new Set(ROUTE_FILE_EXTENSIONS.map((extension) => `route.${extension}`));
/** A value for a `[param]` folder: any text compiles the route; the handler never runs. */
const DYNAMIC_SEGMENT_VALUE = "warm-up";
/** Next's escape for a URL segment that starts with `_` without being private. */
const ESCAPED_UNDERSCORE = /^%5F/i;

/**
 * Every route handler under `routesDir`, as the URL path Next serves it at,
 * following the App Router's folder rules:
 * - `_name` is a private folder: Next serves nothing inside it (shared code
 *   such as `_lib` lives there);
 * - `(name)` is a route group and `@name` a parallel-route slot: both only
 *   organise files and are left out of the URL;
 * - `[id]`, `[...rest]` and `[[...rest]]` are dynamic: any value compiles the
 *   route, so each gets `warm-up`;
 * - `%5Fname` is served as `_name`.
 */
export function apiRoutePaths(routesDir: string, dir = routesDir): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!entry.name.startsWith("_")) {
        paths.push(...apiRoutePaths(routesDir, join(dir, entry.name)));
      }
    } else if (ROUTE_FILE_NAMES.has(entry.name)) {
      const segments = relative(routesDir, dir)
        .split(sep)
        .filter((segment) => segment !== "" && !isLeftOutOfUrl(segment))
        .map(urlSegment);
      paths.push(["/api", ...segments].join("/"));
    }
  }
  return paths.sort();
}

function isLeftOutOfUrl(segment: string): boolean {
  const isGroup = segment.startsWith("(") && segment.endsWith(")");
  const isParallelSlot = segment.startsWith("@");
  return isGroup || isParallelSlot;
}

function urlSegment(segment: string): string {
  if (/^\[.+\]$/.test(segment)) {
    return DYNAMIC_SEGMENT_VALUE;
  }
  return segment.replace(ESCAPED_UNDERSCORE, "_");
}

/**
 * Every web app the tests open: each project's base address, once. Two
 * projects run against two web apps (developer tools on and off, see
 * e2e-servers.ts), and both are cold `next dev` servers, so both are warmed;
 * warming only the first left the second compiling routes inside a test.
 */
export function baseURLsToWarm(config: Pick<FullConfig, "projects">): string[] {
  const urls = config.projects.map((project) => project.use.baseURL);
  if (urls.length === 0 || urls.some((url) => !url)) {
    throw new Error(
      "Playwright global setup needs use.baseURL on every project to warm the web app's routes.",
    );
  }
  return [...new Set(urls as string[])];
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURLs = baseURLsToWarm(config);

  if (!config.configFile) {
    throw new Error("Playwright global setup needs the config file's folder to find the routes.");
  }
  const routesDir = join(dirname(config.configFile), API_ROUTES_FROM_CONFIG);

  // One at a time: next dev compiles one thing at a time anyway, and asking
  // for all of them at once only makes each request wait longer.
  for (const baseURL of baseURLs) {
    for (const path of apiRoutePaths(routesDir)) {
      const response = await warm(path, baseURL);
      if (!response.ok) {
        // A route that fails to compile here would fail its tests later with a
        // less clear message, so stop now and name it.
        throw new Error(
          `Warming ${path} at ${baseURL} failed: OPTIONS answered ${response.status}.`,
        );
      }
    }
  }
}

/**
 * Asks for one route. A dev server that has stopped makes `fetch` throw a
 * bare "fetch failed", which names neither the route nor the server, so the
 * error says both and keeps the original as its cause.
 */
async function warm(path: string, baseURL: string): Promise<Response> {
  try {
    return await fetch(new URL(path, baseURL), { method: "OPTIONS" });
  } catch (error) {
    throw new Error(`Warming ${path} failed: no answer from the web app at ${baseURL}.`, {
      cause: error,
    });
  }
}
