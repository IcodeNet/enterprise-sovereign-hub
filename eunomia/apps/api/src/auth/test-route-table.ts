/**
 * Test helper shared by the two route-protection tests
 * (route-auth-inventory.test.ts and route-role-matrix.test.ts): builds the
 * server the way those tests need it and reads its real route table.
 */
import { join } from "node:path";
import { buildApp } from "../server.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import { MemoryPlatformKeyStore, type PlatformKeyStore } from "../platform/keys.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";

/**
 * Turns Fastify's printed route tree into "METHOD /full/path" entries. Each
 * line is one path segment; its indent (4 characters a level) says which
 * line above it continues. A line it cannot read fails loudly, so a change
 * in Fastify's output can never make routes drop out of the check unseen.
 *
 * Fastify adds two kinds of route itself, and only those are left out: HEAD
 * on a path that also has GET (it mirrors the GET), and OPTIONS on the
 * catch-all path "*" (it answers browsers' CORS checks). A HEAD or OPTIONS
 * route written by hand anywhere else is checked like any other.
 */
export function routesFromTree(tree: string): string[] {
  const stack: string[] = [];
  const routes: string[] = [];
  for (const raw of tree.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line === "") continue;
    const match = /^([│ ]*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line);
    if (!match) throw new Error(`cannot read this line of the route tree: ${JSON.stringify(line)}`);
    const depth = match[1].length / 4;
    stack.length = depth;
    stack.push(match[2]);
    if (match[3] === undefined) continue;
    const path = stack.join("");
    const methods = match[3].split(", ");
    for (const method of methods) {
      if (method === "HEAD" && methods.includes("GET")) continue;
      if (method === "OPTIONS" && path === "*") continue;
      routes.push(`${method} ${path}`);
    }
  }
  return routes;
}

/** Fills a route's `:name` placeholders with a made-up id so it can be requested. */
export function concrete(path: string, id = "route-auth-check"): string {
  return path.replace(/:[A-Za-z]+/g, id);
}

type App = ReturnType<typeof buildApp>;

/**
 * Runs `run` with a server built for route tests, then closes it. Developer
 * tools are on by default so their routes exist and are checked too (pass
 * `devTools: false` to see the server without them). Files go to a throwaway
 * folder, the database address is removed so nothing touches a real
 * database, and the public API's key and conversation stores are in memory,
 * so its routes exist without a database. Pass `platformKeys` to use a key
 * store the test has filled with keys of its own.
 */
export async function withRouteTableApp<T>(
  run: (app: App, routes: string[]) => Promise<T>,
  options: { devTools?: boolean; platformKeys?: PlatformKeyStore } = {},
): Promise<T> {
  return withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDirResult("eunomia-route-table-", async (dir) => {
      const app = buildApp({
        logger: false,
        devTools: options.devTools ?? true,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        publicApi: {
          keys: options.platformKeys ?? new MemoryPlatformKeyStore(),
          publicConversations: new MemoryPublicConversationStore(),
          customerGrants: new MemoryCustomerGrantStore(),
        },
      });
      try {
        await app.ready();
        return await run(app, routesFromTree(app.printRoutes({ commonPrefix: false })));
      } finally {
        await app.close();
      }
    }),
  );
}

/** withTempDir returns nothing; this carries the body's result out. */
async function withTempDirResult<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  let result: T | undefined;
  await withTempDir(prefix, async (dir) => {
    result = await fn(dir);
  });
  return result as T;
}
