import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { availableOnlineModels } from "../agent/online-composer.js";
import { approvedLinkHosts, approvedPhoneNumbers } from "../guardrails/guardrails.js";

function clientsWith(instance: object): string {
  const clients = join(mkdtempSync(join(tmpdir(), "allowances-")), "clients");
  mkdirSync(join(clients, "acme"), { recursive: true });
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify(instance));
  return clients;
}

const env = { EUNOMIA_INSTALLATION: "acme" };

test("a platform's approved links and phones come from its instance; the deployment's still add", () => {
  const clients = clientsWith({
    approvedLinkHosts: ["Acme.example"],
    approvedPhoneNumbers: ["01632 960 111"],
  });
  assert.deepEqual(approvedLinkHosts(env, clients), ["acme.example"]);
  assert.deepEqual(
    approvedLinkHosts({ ...env, EUNOMIA_APPROVED_LINK_HOSTS: "other.example" }, clients),
    ["acme.example", "other.example"],
  );
  assert.deepEqual(approvedPhoneNumbers(env, clients), ["01632960111"]);
});

test("nothing configured: no link and no phone number is approved", () => {
  const clients = clientsWith({});
  assert.deepEqual(approvedLinkHosts(env, clients), []);
  assert.deepEqual(approvedPhoneNumbers(env, clients), []);
});

const ids = (options: Array<{ id: string }>) => options.map((option) => option.id);
const hosted = { ...env, OPENAI_API_KEY: "k" };

test("the platform's model list wins over the deployment's", () => {
  const clients = clientsWith({ onlineModels: ["own-model"] });
  const options = availableOnlineModels(
    { ...hosted, EUNOMIA_ONLINE_MODELS: "deployment-model" },
    "2026-11-08",
    clients,
  );
  assert.deepEqual(ids(options), ["own-model"]);
});

test("a platform with no model list keeps the deployment's", () => {
  const options = availableOnlineModels(
    { ...hosted, EUNOMIA_ONLINE_MODELS: "deployment-model" },
    "2026-11-08",
    clientsWith({}),
  );
  assert.deepEqual(ids(options), ["deployment-model"]);
});

test("no key: a platform's list offers nothing", () => {
  const clients = clientsWith({ onlineModels: ["own-model"] });
  assert.deepEqual(availableOnlineModels(env, "2026-11-08", clients), []);
});
