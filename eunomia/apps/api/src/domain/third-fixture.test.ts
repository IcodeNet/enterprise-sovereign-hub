/**
 * The "third fixture" smoke test (E01, issue #2; plan
 * docs/industrialisation/13-e01-extraction-plan.md, PR 2).
 *
 * Issue #2's acceptance test reads: "third fixture installation starts
 * without core edits". A fixture installation is a client's folder of
 * settings and wording (`clients/<id>/`, JSON and Markdown, no code). The
 * repository ships two of other kinds than Eunomia's own (Brookfield, a
 * council, and Tidewell, a savings platform); a "third" one is any further
 * installation added later. If a new client can be set up from a folder
 * alone, the core really is shared; if it needs a code change, it is not.
 *
 * So this test makes two brand-new installations in a temporary folder,
 * never in the repository, and boots the API against them without touching
 * any code:
 *
 * - a new council, copied from Brookfield (the smallest council folder) with
 *   a new clientId and name;
 * - a new savings platform, copied from Eunomia's own folder (the smallest
 *   savings folder) with a new clientId and name.
 *
 * It checks only that each one starts and answers at all (a smoke test):
 * GET /v1/installation shows the new name, one chat turn answers in that
 * name, and no savings tool runs for the council. The new-domain case (a
 * domain with its own router and intents) is plan PR 8, not this test.
 *
 * The API finds installations through EUNOMIA_CLIENTS_DIR (read once, when
 * the server's modules load), so it is set before the server is imported.
 * Offline: the rule classifier only, no model keys, no network.
 */
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

// The repo's own clients folder, worked out here: importing labels.ts now
// would read EUNOMIA_CLIENTS_DIR before this file has set it.
const REPO_CLIENTS_DIR = resolve(import.meta.dirname, "../../../../clients");

const clientsDir = mkdtempSync(join(tmpdir(), "eunomia-third-fixture-"));
// Cleanup is registered at once, before anything below can fail. If this
// file fails while it loads (a copy, or the server's import), no `after()`
// hook runs, so setUp() below removes the folder itself before rethrowing.
const removeClientsDir = () => rmSync(clientsDir, { recursive: true, force: true });
after(removeClientsDir);

/** Copies a shipped installation under a new id and gives it a new name; returns the new id. */
function newInstallation(from: string, id: string, platformName: string): string {
  const folder = join(clientsDir, id);
  cpSync(join(REPO_CLIENTS_DIR, from), folder, { recursive: true });
  const instancePath = join(folder, "instance.json");
  const instance = JSON.parse(readFileSync(instancePath, "utf8")) as {
    clientId: string;
    branding?: Record<string, string>;
    placeholders?: Record<string, string>;
  };
  instance.clientId = id;
  instance.branding = { ...instance.branding, platformName };
  if (instance.placeholders && "council" in instance.placeholders) {
    instance.placeholders.council = platformName;
  }
  writeFileSync(instancePath, JSON.stringify(instance, null, 2));
  return id;
}

/** Makes the two installations and loads the server against them. */
async function setUp() {
  const council = newInstallation("brookfield", "ashcombe", "Ashcombe Borough Council");
  const savings = newInstallation("eunomia", "harbourline", "Harbourline Savings");

  // Offline and in this process's own folder: no model is called, no deployment name wins.
  process.env.EUNOMIA_CLIENTS_DIR = clientsDir;
  process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
  for (const name of [
    "OPENAI_API_KEY",
    "EUNOMIA_ONLINE_MODELS",
    "EUNOMIA_PLATFORM_NAME",
    "EUNOMIA_ASSISTANT_NAME",
  ]) {
    delete process.env[name];
  }
  process.env.EUNOMIA_INSTALLATION = council;
  const { buildApp } = await import("../server.js");
  const { withTempDir } = await import("../shared/test-temp-dir.js");
  return { COUNCIL: council, SAVINGS: savings, buildApp, withTempDir };
}

let loaded: Awaited<ReturnType<typeof setUp>>;
try {
  loaded = await setUp();
} catch (error) {
  removeClientsDir();
  throw error;
}
const { COUNCIL, SAVINGS, buildApp, withTempDir } = loaded;

const SAVINGS_TOOLS = [
  "getAccountDetails",
  "getFscsCoverage",
  "getAvailableProducts",
  "compareProducts",
];

/** Boots the API as one installation, with its stores in a throwaway folder. */
async function asInstallation(
  installation: string,
  run: (app: ReturnType<typeof buildApp>) => Promise<void>,
): Promise<void> {
  process.env.EUNOMIA_INSTALLATION = installation;
  await withTempDir(`eunomia-${installation}-`, async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
    });
    try {
      await run(app);
    } finally {
      await app.close();
    }
  });
}

async function ask(app: ReturnType<typeof buildApp>, message: string) {
  const response = await app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: "Bearer demo-customer-001" },
    payload: { message },
  });
  return {
    status: response.statusCode,
    ...(response.json() as { reply: string; toolCalled: string | null }),
  };
}

async function installationShown(app: ReturnType<typeof buildApp>) {
  return (await app.inject({ method: "GET", url: "/v1/installation" })).json() as {
    installation: string;
    domain: string;
    branding: { platformName: string };
  };
}

test("the API reads installations from EUNOMIA_CLIENTS_DIR when it is set", async () => {
  const {
    CLIENTS_DIR,
    REPO_CLIENTS_DIR: repoDefault,
    clientsDirFromEnv,
  } = await import("../shared/installation-paths.js");
  assert.equal(repoDefault, REPO_CLIENTS_DIR);
  assert.equal(CLIENTS_DIR, clientsDir);
  assert.equal(clientsDirFromEnv({}), REPO_CLIENTS_DIR, "unset: the repo's clients folder");
  assert.equal(clientsDirFromEnv({ EUNOMIA_CLIENTS_DIR: "  " }), REPO_CLIENTS_DIR);
});

test("a third council, set up from a folder alone, starts and answers in its own name", async () => {
  await asInstallation(COUNCIL, async (app) => {
    const shown = await installationShown(app);
    assert.equal(shown.installation, COUNCIL);
    assert.equal(shown.domain, "councils");
    assert.equal(shown.branding.platformName, "Ashcombe Borough Council");

    const about = await ask(app, "Who are you?");
    assert.equal(about.status, 200);
    assert.match(about.reply, /Ashcombe Borough Council/);
    assert.doesNotMatch(about.reply, /Brookfield/);

    for (const question of ["What's my balance?", "Am I covered by the FSCS?"]) {
      const turn = await ask(app, question);
      assert.equal(turn.status, 200, question);
      assert.ok(!SAVINGS_TOOLS.includes(turn.toolCalled ?? ""), `${question}: ${turn.toolCalled}`);
    }
  });
});

test("a third savings platform, set up from a folder alone, starts and answers in its own name", async () => {
  await asInstallation(SAVINGS, async (app) => {
    const shown = await installationShown(app);
    assert.equal(shown.installation, SAVINGS);
    assert.equal(shown.domain, "savings");
    assert.equal(shown.branding.platformName, "Harbourline Savings");

    const about = await ask(app, "Who are you?");
    assert.equal(about.status, 200);
    assert.match(about.reply, /Harbourline Savings/);
  });
});
