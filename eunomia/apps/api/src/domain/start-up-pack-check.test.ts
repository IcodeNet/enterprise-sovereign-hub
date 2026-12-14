/**
 * The server's start-up pack checks (E04 gap G4): buildApp refuses an
 * installation whose domain pack is incomplete, or whose pack names a router
 * with no adapter even when the platform's instance.json overrides it.
 *
 * Like the third-fixture test, it builds installations and packs in a
 * temporary folder, never in the repository, and points the API at them
 * through EUNOMIA_CLIENTS_DIR and EUNOMIA_DOMAINS_DIR (read once, when the
 * server's modules load), so both are set before the server is imported.
 * Offline: the rule classifier only, no model keys, no network.
 */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

// The repository's folders, worked out here: importing domain-pack.ts now
// would read EUNOMIA_DOMAINS_DIR before this file has set it.
const REPO = resolve(import.meta.dirname, "../../../..");
const root = mkdtempSync(join(tmpdir(), "eunomia-start-up-pack-"));
const removeRoot = () => rmSync(root, { recursive: true, force: true });
after(removeRoot);
const clients = join(root, "clients");
const domains = join(root, "domains");

function writeJson(path: string, value: unknown): void {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function setUpFolders(): void {
  // The shipped savings pack, as it is: a working installation, the control.
  cpSync(join(REPO, "domains", "savings"), join(domains, "savings"), { recursive: true });
  cpSync(join(REPO, "clients", "eunomia"), join(clients, "control"), { recursive: true });
  // A partial pack: loads (nothing it sets is wrong) but has no intents, features or wording.
  writeJson(join(domains, "partial", "pack.json"), { domain: "partial" });
  writeJson(join(clients, "partial", "instance.json"), { domain: "partial" });
  // The savings pack naming a router with no adapter; the platform overrides it with one that exists.
  const routed = JSON.parse(readFileSync(join(REPO, "domains", "savings", "pack.json"), "utf8"));
  writeJson(join(domains, "routed", "pack.json"), { ...routed, domain: "routed", router: "nope" });
  writeJson(join(clients, "routed", "instance.json"), { domain: "routed", router: "savings" });
}

async function setUp() {
  setUpFolders();
  process.env.EUNOMIA_CLIENTS_DIR = clients;
  process.env.EUNOMIA_DOMAINS_DIR = domains;
  process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
  for (const name of ["OPENAI_API_KEY", "EUNOMIA_ONLINE_MODELS"]) delete process.env[name];
  const { buildApp } = await import("../server.js");
  return buildApp;
}

let buildApp: Awaited<ReturnType<typeof setUp>>;
try {
  buildApp = await setUp();
} catch (error) {
  removeRoot();
  throw error;
}

/** Builds the app as one installation, with its stores in the temporary folder. */
function build(installation: string) {
  process.env.EUNOMIA_INSTALLATION = installation;
  const dir = join(root, "stores", installation);
  mkdirSync(dir, { recursive: true });
  return buildApp({
    approvalStorePath: join(dir, "approvals.json"),
    challengeStorePath: join(dir, "challenges.json"),
    traceStorePath: join(dir, "traces.json"),
    policyAuditPath: join(dir, "policy-audit.jsonl"),
    logger: false,
  });
}

test("the control: the shipped savings pack, read from the temporary folder, starts", async () => {
  const app = build("control");
  await app.close();
});

test("a partial pack stops the start, naming the file and each missing field", () => {
  assert.throws(
    () => build("partial"),
    (error: Error) =>
      error.message.startsWith(
        `${join(domains, "partial", "pack.json")} is not a valid domain pack, so the server will not start:`,
      ) &&
      error.message.includes("  - intents: must list the intents this domain allows") &&
      error.message.includes("  - features: must be set, with goals and suggestions") &&
      error.message.includes("  - defaults: must be set, with the domain's wording"),
  );
});

test("a pack's unknown router stops the start, even when the platform names another", () => {
  assert.throws(
    () => build("routed"),
    (error: Error) =>
      error.message.startsWith(
        "The installation names an unknown router, so the server will not start:",
      ) &&
      error.message.includes(
        `  - ${join(domains, "routed", "pack.json")}: router "nope" has no adapter (known: savings, councils)`,
      ),
  );
});
