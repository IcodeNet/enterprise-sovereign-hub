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
 */

/** The web app's API routes, from the folder playwright.config.ts sits in. */
const API_ROUTES_FROM_CONFIG = join("apps", "web", "app", "api");
const ROUTE_FILE = "route.ts";
/** A value for a `[param]` folder: any text compiles the route; the handler never runs. */
const DYNAMIC_SEGMENT_VALUE = "warm-up";

/** Every `route.ts` under `routesDir`, as the URL path Next serves it at. */
export function apiRoutePaths(routesDir: string, dir = routesDir): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      paths.push(...apiRoutePaths(routesDir, full));
    } else if (entry.name === ROUTE_FILE) {
      const segments = relative(routesDir, dir)
        .split(sep)
        .filter((segment) => segment !== "")
        .map((segment) => (/^\[.+\]$/.test(segment) ? DYNAMIC_SEGMENT_VALUE : segment));
      paths.push(`/api/${segments.join("/")}`);
    }
  }
  return paths.sort();
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) {
    throw new Error("Playwright global setup needs use.baseURL to warm the web app's routes.");
  }

  if (!config.configFile) {
    throw new Error("Playwright global setup needs the config file's folder to find the routes.");
  }
  const routesDir = join(dirname(config.configFile), API_ROUTES_FROM_CONFIG);

  // One at a time: next dev compiles one thing at a time anyway, and asking
  // for all of them at once only makes each request wait longer.
  for (const path of apiRoutePaths(routesDir)) {
    const response = await fetch(new URL(path, baseURL), { method: "OPTIONS" });
    if (!response.ok) {
      // A route that fails to compile here would fail its tests later with a
      // less clear message, so stop now and name it.
      throw new Error(`Warming ${path} failed: OPTIONS answered ${response.status}.`);
    }
  }
}
