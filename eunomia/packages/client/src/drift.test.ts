/**
 * The client cannot fall behind the API: every path and method in the OpenAPI
 * file (docs/public-api.openapi.json) needs a client method, and the committed
 * types must be exactly what the generator makes from that file today.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createEunomiaClient } from "./client.js";
import { OPERATIONS } from "./generated/api.js";
import { operationName, render } from "../scripts/generate.mjs";

const SPEC_PATH = new URL("../../../docs/public-api.openapi.json", import.meta.url);
const GENERATED_PATH = new URL("./generated/api.ts", import.meta.url);
const spec = JSON.parse(readFileSync(SPEC_PATH, "utf8")) as {
  paths: Record<string, Record<string, { operationId?: string }>>;
};
const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

const specOperations = Object.entries(spec.paths).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([key]) => HTTP_METHODS.includes(key))
    .map(([method, operation]) => ({
      method: method.toUpperCase(),
      path,
      name: operationName(method, path, operation),
    })),
);

test("the spec still has the operations this test expects to see (guards the test itself)", () => {
  assert.equal(specOperations.length, 7);
});

test("every path and method in the spec has a client method", () => {
  const client = createEunomiaClient({ baseUrl: "http://127.0.0.1:1", platformKey: "k" });
  for (const { method, path, name } of specOperations) {
    assert.equal(
      typeof (client as unknown as Record<string, unknown>)[name],
      "function",
      `${method} ${path} has no client method "${name}"`,
    );
    const known = OPERATIONS[name as keyof typeof OPERATIONS];
    assert.ok(known, `${method} ${path} is missing from the generated operations`);
    assert.equal(known.method, method);
    assert.equal(known.path, path);
  }
});

test("the client has no method the spec does not describe", () => {
  const client = createEunomiaClient({ baseUrl: "http://127.0.0.1:1", platformKey: "k" });
  const fromSpec = specOperations.map((operation) => operation.name).sort();
  assert.deepEqual(Object.keys(client).sort(), fromSpec);
});

test("each method sends the method and path the spec gives", async () => {
  const seen: Array<{ method: string; path: string }> = [];
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: "k",
    fetch: async (url, init) => {
      seen.push({ method: String(init?.method), path: new URL(String(url)).pathname });
      return new Response("{}", { status: 200 });
    },
  });
  const anyClient = client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const { method, path, name } of specOperations) {
    const args = path.includes("{id}") ? ["abc", {}] : [{}];
    await anyClient[name]!(...args);
    assert.deepEqual(seen.at(-1), { method, path: path.replace("{id}", "abc") });
  }
});

test("the committed generated types are what the generator makes from the spec", () => {
  assert.equal(
    readFileSync(GENERATED_PATH, "utf8"),
    render(spec),
    "src/generated/api.ts is out of date: run `pnpm --filter @eunomia/client generate`",
  );
});
