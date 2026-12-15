/**
 * E11 (issue #12), doc 21 next PR 1: the installation's `instance.json` and
 * the "has it a corpus?" answer are read once per process, keyed by the
 * file's absolute path, instead of on every request. A change on disk needs
 * a restart, like the domain packs, `tools.json` and the FAQ corpus.
 */
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { mock } from "node:test";
import { hasCorpus } from "../knowledge/corpus-faq.js";
import {
  installationBranding,
  installationPlaceholders,
  installationSettings,
} from "./domain-pack.js";

/** A fresh temporary `clients/` folder, one installation per entry. */
function clientsWith(installations: Record<string, object | null>, corpus: string[] = []): string {
  const clients = join(mkdtempSync(join(tmpdir(), "files-once-")), "clients");
  for (const [id, instance] of Object.entries(installations)) {
    mkdirSync(join(clients, id), { recursive: true });
    if (instance) writeFileSync(join(clients, id, "instance.json"), JSON.stringify(instance));
  }
  for (const id of corpus) mkdirSync(join(clients, id, "corpus"), { recursive: true });
  return clients;
}

/**
 * Counts the calls of one `node:fs` function made with a path under `folder`.
 * `syncBuiltinESMExports` makes the code's own `import { readFileSync }`
 * see the mock, and again the original once it is restored.
 */
function countCalls(
  name: "readFileSync" | "existsSync",
  folder: string,
): {
  count: () => number;
  restore: () => void;
} {
  const spy = mock.method(fs, name);
  syncBuiltinESMExports();
  return {
    count: () =>
      spy.mock.calls.filter((call) => resolve(String(call.arguments[0])).startsWith(folder)).length,
    restore: () => {
      spy.mock.restore();
      syncBuiltinESMExports();
    },
  };
}

const acme = { EUNOMIA_INSTALLATION: "acme" };

test("instance.json is read once across many calls", () => {
  const clients = clientsWith({ acme: { domain: "councils", segments: ["resident"] } });
  const reads = countCalls("readFileSync", clients);
  try {
    for (let call = 0; call < 50; call++) {
      assert.equal(installationSettings(acme, clients).domain, "councils");
      assert.equal(installationBranding(acme, clients).assistantName, "Eunomia");
    }
    assert.equal(reads.count(), 1);
  } finally {
    reads.restore();
  }
});

test("a change to instance.json on disk is not seen until a restart", () => {
  const clients = clientsWith({ acme: { domain: "councils" } });
  assert.equal(installationSettings(acme, clients).domain, "councils");
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({ domain: "savings" }));
  assert.equal(installationSettings(acme, clients).domain, "councils");
});

test("a missing or unreadable instance.json is not kept: once written, it is read", () => {
  const clients = clientsWith({ acme: null });
  assert.equal(installationSettings(acme, clients).domain, "savings");
  writeFileSync(join(clients, "acme", "instance.json"), "{ not json");
  assert.equal(installationSettings(acme, clients).domain, "savings");
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({ domain: "councils" }));
  assert.equal(installationSettings(acme, clients).domain, "councils");
});

test("different installations and different clients folders never share a cached file", () => {
  const first = clientsWith({ acme: { domain: "councils" }, other: { domain: "savings" } });
  const second = clientsWith({ acme: { domain: "savings", segments: ["business"] } });
  for (let round = 0; round < 3; round++) {
    assert.equal(installationSettings(acme, first).domain, "councils");
    assert.equal(installationSettings({ EUNOMIA_INSTALLATION: "other" }, first).domain, "savings");
    assert.deepEqual(installationSettings(acme, second), {
      installation: "acme",
      domain: "savings",
      segment: "business",
    });
  }
});

test("the kept instance cannot be changed by a caller", () => {
  const clients = clientsWith({ acme: { placeholders: { phone: "01632 960 111" } } });
  const placeholders = installationPlaceholders(acme, clients);
  assert.throws(() => {
    placeholders.phone = "changed";
  }, TypeError);
  assert.equal(installationPlaceholders(acme, clients).phone, "01632 960 111");
});

test("whether an installation has a corpus is checked once across many calls", () => {
  const clients = clientsWith({ acme: {} }, ["acme"]);
  const checks = countCalls("existsSync", clients);
  try {
    for (let call = 0; call < 50; call++) assert.equal(hasCorpus("acme", clients), true);
    // The corpus folder and instance.json: two checks, made once.
    assert.equal(checks.count(), 2);
  } finally {
    checks.restore();
  }
});

test("the corpus answer is kept per installation and per clients folder", () => {
  const withCorpus = clientsWith({ acme: {}, plain: {} }, ["acme"]);
  const without = clientsWith({ acme: {} });
  for (let round = 0; round < 3; round++) {
    assert.equal(hasCorpus("acme", withCorpus), true);
    assert.equal(hasCorpus("plain", withCorpus), false);
    assert.equal(hasCorpus("acme", without), false);
  }
  // Kept until a restart: removing the corpus changes nothing in this process.
  rmSync(join(withCorpus, "acme", "corpus"), { recursive: true });
  assert.equal(hasCorpus("acme", withCorpus), true);
});

test("an installation with no corpus folder is checked once, and stays 'no' until a restart", () => {
  const clients = clientsWith({ plain: {} });
  const checks = countCalls("existsSync", clients);
  try {
    for (let call = 0; call < 50; call++) assert.equal(hasCorpus("plain", clients), false);
    // Only the corpus folder is looked for: with none, instance.json is not checked.
    assert.equal(checks.count(), 1);
  } finally {
    checks.restore();
  }
  mkdirSync(join(clients, "plain", "corpus"));
  assert.equal(hasCorpus("plain", clients), false);
});

test("a 'no' caused only by a missing instance.json is not kept: once written, the corpus is seen", () => {
  const clients = clientsWith({ acme: null }, ["acme"]);
  assert.equal(hasCorpus("acme", clients), false);
  assert.equal(hasCorpus("acme", clients), false);
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({}));
  assert.equal(hasCorpus("acme", clients), true);
});
