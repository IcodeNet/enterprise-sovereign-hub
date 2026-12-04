import assert from "node:assert/strict";
import test from "node:test";
import { pageDescription, pageTitle, readPageInstallation } from "./page-installation";

const branding = {
  assistantName: "Eunomia",
  platformName: "Brookfield District Council",
  role: "the residents' assistant",
};
const env = { EUNOMIA_API_URL: "http://api.internal:8787" };

test("the page reads the installation from the server-side API address, never from a cache", async () => {
  let called: { url: string; init?: RequestInit } | undefined;
  const fake = (async (url: string, init?: RequestInit) => {
    called = { url, init };
    return Response.json({ branding });
  }) as typeof fetch;
  const view = await readPageInstallation(fake, env);
  assert.equal(called?.url, "http://api.internal:8787/v1/installation");
  assert.equal(called?.init?.cache, "no-store");
  assert.ok(called?.init?.signal, "a slow API must not hold the page up");
  assert.deepEqual(view, { branding });
});

test("an API that is down or refuses leaves the page on the base theme", async () => {
  const down = (async () => {
    throw new Error("connection refused");
  }) as typeof fetch;
  assert.equal(await readPageInstallation(down, env), null);
  const refused = (async () => new Response("no", { status: 503 })) as typeof fetch;
  assert.equal(await readPageInstallation(refused, env), null);
});

test("the title and description name this installation", () => {
  assert.equal(pageTitle(branding), "Eunomia · Brookfield District Council");
  assert.equal(pageTitle({ assistantName: "Eunomia", platformName: "" }), "Eunomia");
  assert.equal(
    pageDescription(branding),
    "Eunomia, the residents' assistant for Brookfield District Council.",
  );
});
