import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defaultFaqSource, turnFaq } from "./corpus-faq.js";

const env = { EUNOMIA_INSTALLATION: "acme" };

/** An installation "acme" in a domain, optionally with a corpus folder that fails its setup check. */
function installation(domain: "savings-like" | "councils-like", brokenCorpus: boolean) {
  const root = mkdtempSync(join(tmpdir(), "turn-faq-"));
  const clients = join(root, "clients");
  const domains = join(root, "domains");
  // A folder where a corpus file should be: the corpus cannot be read.
  mkdirSync(join(clients, "acme", brokenCorpus ? "corpus/broken.md" : ""), { recursive: true });
  mkdirSync(join(domains, domain), { recursive: true });
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({ domain }));
  writeFileSync(
    join(domains, domain, "pack.json"),
    JSON.stringify({ domain, features: { builtinFaq: domain === "savings-like" } }),
  );
  return { clients, domains };
}

test("a council whose corpus fails finds nothing; it is never answered from savings passages", async () => {
  const { clients, domains } = installation("councils-like", true);
  const errors: unknown[] = [];
  const faq = await turnFaq("corpus", (error) => errors.push(error), env, clients, domains);
  assert.equal(faq.source, "none");
  assert.deepEqual(await faq.search?.("council tax", 3), []);
  assert.equal(errors.length, 1, "the failure is reported");
});

test("a developer asking a council for the built-in passages still gets none of them", async () => {
  const { clients, domains } = installation("councils-like", false);
  const faq = await turnFaq("builtin", () => undefined, env, clients, domains);
  assert.equal(faq.source, "none");
  assert.ok(faq.search);
});

test("a savings domain keeps the built-in passages when its corpus fails", async () => {
  const { clients, domains } = installation("savings-like", true);
  const faq = await turnFaq("corpus", () => undefined, env, clients, domains);
  assert.deepEqual(faq, { search: undefined, source: "builtin" });
});

test("the real packs: only savings may use the built-in passages", () => {
  assert.equal(defaultFaqSource({ EUNOMIA_INSTALLATION: "eunomia" }), "builtin");
  assert.equal(defaultFaqSource({ EUNOMIA_INSTALLATION: "brookfield" }), "corpus");
});
