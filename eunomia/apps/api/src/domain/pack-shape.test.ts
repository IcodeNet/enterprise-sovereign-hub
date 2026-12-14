/**
 * The domain pack shape check (E04 gap G4, pack-shape.ts): each mistake a
 * pack can make is refused with a message naming the field, the shipped
 * packs pass, and a broken pack file does not load, naming the file.
 */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ALL_INTENTS } from "../agent/test-intents.js";
import { ROUTER_ADAPTERS } from "../agent/intent-router.js";
import {
  assertInstallationPack,
  DOMAINS_DIR,
  domainPack,
  installationRouterErrors,
} from "./domain-pack.js";
import { KNOWN_INTENTS, packRouterErrors, packShapeErrors } from "./pack-shape.js";

function shipped(domain: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(DOMAINS_DIR, domain, "pack.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

/** The savings pack with one change; the errors it gets. */
function savingsWith(change: (pack: Record<string, unknown>) => void): string[] {
  const pack = shipped("savings");
  change(pack);
  return packShapeErrors(pack, "savings");
}

test("the shipped packs are well formed", () => {
  assert.deepEqual(packShapeErrors(shipped("savings"), "savings"), []);
  assert.deepEqual(packShapeErrors(shipped("councils"), "councils"), []);
});

test("the check knows every intent the policy knows, and no other", () => {
  assert.deepEqual([...KNOWN_INTENTS].sort(), [...ALL_INTENTS].sort());
});

test("an intent the core does not know is refused, naming it (the old savings 'goal')", () => {
  const errors = savingsWith((pack) => (pack.intents as string[]).push("goal"));
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /^intents: "goal" is not a known intent \(known: about, /);
});

test("an intent listed twice, or no intents, is refused", () => {
  assert.deepEqual(
    savingsWith((pack) => (pack.intents as string[]).push("faq")),
    ['intents: "faq" is listed twice'],
  );
  // With no intents, the pack's writes could never be used either.
  assert.deepEqual(
    savingsWith((pack) => (pack.intents = [])),
    [
      "intents: must list the intents this domain allows",
      'writes: set, but intents does not list "write", so they would never be used',
    ],
  );
});

test("a fallback that is unknown, or not in the pack's intents, is refused", () => {
  assert.match(
    savingsWith((pack) => (pack.fallbackIntent = "faqs")).join(),
    /^fallbackIntent: "faqs" is not a known intent/,
  );
  // With no intents at all, the message says what to add, not that a list is missing faq.
  const noIntents = shipped("councils");
  delete noIntents.intents;
  assert.deepEqual(packShapeErrors(noIntents, "councils", { complete: false }), [
    'fallbackIntent: "faq" is set, but the pack has no intents list to allow it; add intents, listing "faq"',
  ]);
  const councils = shipped("councils");
  councils.intents = (councils.intents as string[]).filter((intent) => intent !== "faq");
  assert.deepEqual(packShapeErrors(councils, "councils"), [
    'fallbackIntent: "faq" must also be in intents; a question outside the pack must not go to an intent the domain does not allow',
  ]);
});

test("a misspelt or unknown top-level field is refused; a note is allowed", () => {
  assert.match(
    savingsWith((pack) => (pack.fallbackIntents = null)).join(),
    /^fallbackIntents: not a field a pack may set/,
  );
  assert.deepEqual(
    savingsWith((pack) => (pack._anotherNote = "for people")),
    [],
  );
});

test("a feature the core does not have, or a switch of the wrong kind, is refused", () => {
  assert.match(
    savingsWith((pack) => ((pack.features as Record<string, unknown>).goal = true)).join(),
    /^features\.goal: not a feature the core has/,
  );
  assert.deepEqual(
    savingsWith((pack) => ((pack.features as Record<string, unknown>).goals = "yes")),
    ["features.goals: must be true or false"],
  );
  assert.deepEqual(
    savingsWith((pack) => ((pack.features as Record<string, unknown>).suggestions = "model")),
    ["features.suggestions: must be one of agent, starters"],
  );
  assert.deepEqual(
    savingsWith((pack) => ((pack.features as Record<string, unknown>).builtinFaq = 1)),
    ["features.builtinFaq: must be true or false, or left out"],
  );
  assert.deepEqual(
    savingsWith((pack) => delete pack.features),
    ["features: must be set, with goals and suggestions"],
  );
});

/** The savings pack with other data reads; the errors it gets. */
function withReads(dataReads: unknown): string[] {
  return savingsWith((pack) => (pack.dataReads = dataReads));
}

test("data reads must be distinct tool names, and nothing else", () => {
  assert.deepEqual(withReads({ reads: [] }), [
    "dataReads.reads: must list at least one read, or dataReads be left out",
  ]);
  assert.deepEqual(withReads({ reads: ["list accounts"] }), [
    'dataReads.reads: "list accounts" is not a tool name',
  ]);
  assert.deepEqual(withReads({ reads: ["listAccounts", "listAccounts"] }), [
    'dataReads.reads: "listAccounts" is listed twice',
  ]);
  assert.deepEqual(withReads({ reads: ["giveNotice"] }), [
    'dataReads.reads: "giveNotice" is also a record tool or write',
  ]);
  assert.deepEqual(withReads({ reads: ["listAccounts"], read: [] }), [
    "dataReads.read: not a field (known: reads)",
  ]);
  assert.deepEqual(withReads(["listAccounts"]), ['dataReads: must be an object, {"reads": [...]}']);
});

test("records or writes in a pack whose intents never use them are refused", () => {
  assert.deepEqual(
    savingsWith((pack) => (pack.intents = (pack.intents as string[]).filter((i) => i !== "write"))),
    ['writes: set, but intents does not list "write", so they would never be used'],
  );
});

test("the domain must be the pack's folder, the router a name, and the wording sections objects", () => {
  assert.deepEqual(
    savingsWith((pack) => (pack.domain = "saving")),
    ['domain: must be "savings", the pack\'s folder name'],
  );
  assert.deepEqual(
    savingsWith((pack) => (pack.router = "")),
    ["router: must name a router adapter, or be left out to use the domain's name"],
  );
  assert.deepEqual(
    savingsWith((pack) => (pack.floor = "Samaritans")),
    ["floor: must be an object"],
  );
  assert.deepEqual(
    savingsWith((pack) => delete pack.defaults),
    ["defaults: must be set, with the domain's wording"],
  );
  assert.deepEqual(packShapeErrors([], "savings"), ["the file must hold one JSON object"]);
});

test("a router with no adapter is named with its file", () => {
  assert.deepEqual(
    packRouterErrors(
      [
        { file: "domains/x/pack.json", router: "savings" },
        { file: "clients/y/instance.json", router: "council" },
        { file: "clients/z/instance.json", router: undefined },
      ],
      ["savings", "councils"],
    ),
    ['clients/y/instance.json: router "council" has no adapter (known: savings, councils)'],
  );
  // The shipped installations name only routers that exist.
  const adapters = Object.keys(ROUTER_ADAPTERS);
  for (const installation of ["eunomia", "tidewell", "brookfield"]) {
    assert.deepEqual(
      installationRouterErrors(adapters, { EUNOMIA_INSTALLATION: installation }),
      [],
    );
  }
});

test("a broken pack file does not load: the message names the file and each field", () => {
  const dir = mkdtempSync(join(tmpdir(), "eunomia-pack-shape-"));
  try {
    cpSync(join(DOMAINS_DIR, "savings"), join(dir, "savings"), { recursive: true });
    const file = join(dir, "savings", "pack.json");
    const pack = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    (pack.intents as string[]).push("goal");
    (pack.features as Record<string, unknown>).goal = true;
    writeFileSync(file, JSON.stringify(pack));
    assert.throws(
      () => domainPack("savings", dir),
      (error: Error) =>
        error.message.startsWith(
          `${file} is not a valid domain pack, so the server will not start:`,
        ) &&
        error.message.includes('  - intents: "goal" is not a known intent') &&
        error.message.includes("  - features.goal: not a feature the core has"),
    );

    mkdirSync(join(dir, "broken"));
    writeFileSync(join(dir, "broken", "pack.json"), "{ not json");
    assert.throws(
      () => domainPack("broken", dir),
      (error: Error) =>
        error.message.startsWith(`${join(dir, "broken", "pack.json")} could not be read as JSON`),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a partial pack loads; the server's own installation needs the required fields", () => {
  // A test may build a pack holding only the part it reads; what it sets is still checked.
  assert.deepEqual(
    packShapeErrors({ domain: "d", features: { builtinFaq: true } }, "d", { complete: false }),
    [],
  );
  assert.deepEqual(packShapeErrors({ domain: "d", intents: ["goal"] }, "d", { complete: false }), [
    packShapeErrors({ domain: "d", intents: ["goal"] }, "d")[0],
  ]);
  const dir = mkdtempSync(join(tmpdir(), "eunomia-pack-start-"));
  try {
    const clients = join(dir, "clients");
    const domains = join(dir, "domains");
    mkdirSync(join(clients, "acme"), { recursive: true });
    mkdirSync(join(domains, "d"), { recursive: true });
    writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({ domain: "d" }));
    writeFileSync(join(domains, "d", "pack.json"), JSON.stringify({ domain: "d" }));
    assert.equal(domainPack("d", domains).domain, "d");
    assert.throws(
      () => assertInstallationPack({ EUNOMIA_INSTALLATION: "acme" }, clients, domains),
      (error: Error) =>
        error.message.startsWith(`${join(domains, "d", "pack.json")} is not a valid domain pack`) &&
        error.message.includes("  - intents: must list the intents this domain allows") &&
        error.message.includes("  - features: must be set") &&
        error.message.includes("  - defaults: must be set"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The shipped installations pass in full.
  for (const installation of ["eunomia", "tidewell", "brookfield"]) {
    assertInstallationPack({ EUNOMIA_INSTALLATION: installation });
  }
});
