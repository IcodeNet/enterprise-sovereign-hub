import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installationRouterName } from "../domain/domain-pack.js";
import { savingsRouter } from "../domain/routers/savings.js";
import {
  classifyIntent,
  CLASSIFY_SYSTEM_PROMPT,
  type IntentClassification,
} from "./intent-classifier.js";
import { installationRouter, routerAdapter, type RouterAdapter } from "./intent-router.js";

const noModels = { allowModels: false } as const;

test("each installation's router: savings for a savings platform, the council's own for a council", () => {
  assert.equal(installationRouterName({ EUNOMIA_INSTALLATION: "eunomia" }), "savings");
  assert.equal(installationRouterName({ EUNOMIA_INSTALLATION: "brookfield" }), "councils");
  assert.equal(installationRouter({ EUNOMIA_INSTALLATION: "eunomia" }), savingsRouter);
  assert.equal(savingsRouter.modelPrompt, CLASSIFY_SYSTEM_PROMPT);
});

test("an installation may name another adapter; the pack's is used otherwise, then the domain's name", () => {
  const root = mkdtempSync(join(tmpdir(), "router-"));
  const clients = join(root, "clients");
  const domains = join(root, "domains");
  for (const [id, instance] of [
    ["own", { domain: "d", router: "elsewhere" }],
    ["plain", { domain: "d" }],
    ["bare", { domain: "e" }],
  ] as const) {
    mkdirSync(join(clients, id), { recursive: true });
    writeFileSync(join(clients, id, "instance.json"), JSON.stringify(instance));
  }
  for (const [domain, pack] of [
    ["d", { domain: "d", router: "savings" }],
    ["e", { domain: "e" }],
  ] as const) {
    mkdirSync(join(domains, domain), { recursive: true });
    writeFileSync(join(domains, domain, "pack.json"), JSON.stringify(pack));
  }
  const name = (id: string) =>
    installationRouterName({ EUNOMIA_INSTALLATION: id }, clients, domains);
  assert.equal(name("own"), "elsewhere");
  assert.equal(name("plain"), "savings");
  assert.equal(name("bare"), "e");
});

test("a router name with no adapter is refused, naming the adapters there are", () => {
  assert.throws(
    () => routerAdapter("pensions"),
    /router "pensions" has no adapter; known: savings, councils/,
  );
});

test("the core runs whichever adapter it is given: its rules decide, not the savings rules", async () => {
  const seen: string[] = [];
  const parrot: RouterAdapter = {
    name: "parrot",
    rules: {
      async classify(message): Promise<IntentClassification> {
        seen.push(message);
        return {
          intent: "faq",
          classifier: "rule",
          degradationReason: null,
          providerUsage: {
            primaryConfigured: false,
            primaryAttempted: false,
            primaryAttempts: 0,
            fallbackUsed: false,
            fallbackReason: null,
            circuitOpen: false,
          },
          confidence: 0.95,
        };
      },
    },
    modelPrompt: "Classify parrot questions.",
    modelIntents: ["faq", "unknown"],
  };
  // The savings rules read this as a balance lookup.
  const message = "What is my balance?";
  const savings = await classifyIntent(
    message,
    { customerId: "c" },
    { ...noModels, router: savingsRouter },
  );
  assert.equal(savings.intent, "balance");
  const routed = await classifyIntent(
    message,
    { customerId: "c" },
    { ...noModels, router: parrot },
  );
  assert.equal(routed.intent, "faq");
  assert.deepEqual(seen, [message]);
});
