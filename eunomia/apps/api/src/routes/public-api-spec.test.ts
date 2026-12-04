import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { registerPublicApiRoutes, type PublicApiDeps } from "./public-api.js";
import { publicOpenApi } from "./public-api-spec.js";

const committed = resolve(import.meta.dirname, "../../../../docs/public-api.openapi.json");

test("the committed specification is what the code generates", () => {
  assert.deepEqual(JSON.parse(readFileSync(committed, "utf8")), publicOpenApi());
});

test("every public route is in the specification, and nothing else is", async () => {
  const app = Fastify();
  const registered: string[] = [];
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) {
      if (method !== "HEAD") registered.push(`${method.toLowerCase()} ${route.url}`);
    }
  });
  registerPublicApiRoutes(app, { keys: {}, publicConversations: {} } as unknown as PublicApiDeps);
  await app.ready();
  const specified = Object.entries(publicOpenApi().paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => `${method} ${path.replace("{id}", ":id")}`),
  );
  assert.deepEqual(registered.sort(), specified.sort());
});
