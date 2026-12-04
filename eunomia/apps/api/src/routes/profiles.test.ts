import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerProfileRoutes } from "./profiles.js";

const env = { EUNOMIA_INSTALLATION: "brookfield" };

async function appWith(devTools: boolean) {
  const app = Fastify();
  registerProfileRoutes(app, devTools, env);
  await app.ready();
  return app;
}

const get = (app: Awaited<ReturnType<typeof appWith>>, token?: string) =>
  app.inject({
    method: "GET",
    url: "/v1/profiles",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

test("developer tools off: a resident gets their own row and never another address", async () => {
  const response = await get(await appWith(false), "demo-customer-001");
  assert.equal(response.statusCode, 200);
  const body = response.json() as { people: Array<{ customerId: string }> };
  assert.deepEqual(
    body.people.map((person) => person.customerId),
    ["customer-001"],
  );
  assert.doesNotMatch(response.body, /Quay Road/);
});

test("developer tools on: every test person, for the picker", async () => {
  const body = (await get(await appWith(true), "demo-customer-001")).json() as {
    label: string;
    people: unknown[];
  };
  assert.equal(body.label, "Resident profile");
  assert.equal(body.people.length, 6);
});

test("not signed in: refused, developer tools or not", async () => {
  assert.equal((await get(await appWith(true))).statusCode, 401);
  assert.equal((await get(await appWith(false))).statusCode, 401);
});
