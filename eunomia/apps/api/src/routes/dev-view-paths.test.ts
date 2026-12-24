/**
 * Issue #73 item 3: the file paths the developer view shows.
 *
 * With EUNOMIA_CLIENTS_DIR unset, every path must stay exactly what it was
 * before the setting existed; `__golden__/dev-view-paths.json` holds that
 * output for each installation in the repository's `clients/` folder,
 * captured from the code before this change. With the setting on, a path
 * is never shown as "../…" (from the custom folder's parent): files in the
 * configured folder are shown from it, as "$EUNOMIA_CLIENTS_DIR/…".
 */
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { REPO_CLIENTS_DIR } from "../shared/installation-paths.js";
import { installationPanel, type InstallationPanelView } from "./dev-installation.js";

const probes = async () => ({});
const GOLDEN = join(import.meta.dirname, "__golden__", "dev-view-paths.json");

/** Every field of the developer view that carries a file or folder path. */
function pathsOf(view: InstallationPanelView) {
  return {
    folders: view.folders,
    corpus: view.faq.corpus?.folder ?? null,
    toolData: view.tools.map((tool) => tool.data),
    records: view.records.file,
    theme: [view.theme.file, ...view.theme.errors],
    logo: [view.logo.file, ...view.logo.errors],
    profiles: [view.profiles.file, ...view.profiles.errors],
  };
}

const repoInstallations = () =>
  readdirSync(REPO_CLIENTS_DIR).filter((id) =>
    existsSync(join(REPO_CLIENTS_DIR, id, "instance.json")),
  );

async function pathsFor(id: string, env: NodeJS.ProcessEnv = {}, clientsDir?: string) {
  const view = await installationPanel({
    probes,
    databaseUrl: null,
    env: { ...env, EUNOMIA_INSTALLATION: id },
    ...(clientsDir ? { clientsDir } : {}),
  });
  return { view, paths: pathsOf(view) };
}

test("setting unset: every path the developer view shows is unchanged for the repository's installations", async () => {
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, unknown>;
  const ids = repoInstallations();
  assert.deepEqual(ids.sort(), Object.keys(golden).sort());
  for (const id of ids) {
    assert.deepEqual((await pathsFor(id)).paths, golden[id], id);
  }
});

test("setting on: paths are shown from the configured folder, never as ../…", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "eunomia-dev-paths-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const custom = join(parent, "my-installations");
  cpSync(REPO_CLIENTS_DIR, custom, { recursive: true });

  for (const id of repoInstallations()) {
    const { view, paths } = await pathsFor(id, { EUNOMIA_CLIENTS_DIR: custom }, custom);
    assert.doesNotMatch(JSON.stringify(view), /\.\.\//, id);
    assert.equal(paths.folders.platform, `$EUNOMIA_CLIENTS_DIR/${id}`);
  }
  const brookfield = (await pathsFor("brookfield", { EUNOMIA_CLIENTS_DIR: custom }, custom)).paths;
  assert.deepEqual(brookfield.folders, {
    platform: "$EUNOMIA_CLIENTS_DIR/brookfield",
    domain: "domains/councils",
  });
  assert.equal(brookfield.corpus, "$EUNOMIA_CLIENTS_DIR/brookfield/corpus");
  assert.equal(brookfield.theme[0], "$EUNOMIA_CLIENTS_DIR/brookfield/theme.json");
  assert.equal(brookfield.logo[0], "$EUNOMIA_CLIENTS_DIR/brookfield/logo.json");
  assert.equal(brookfield.profiles[0], "$EUNOMIA_CLIENTS_DIR/brookfield/residents.json");
  assert.equal(brookfield.records, "$EUNOMIA_CLIENTS_DIR/brookfield/tools.json");
  // A domain's own file is in the repository, so it keeps its repository path.
  const eunomia = (await pathsFor("eunomia", { EUNOMIA_CLIENTS_DIR: custom }, custom)).paths;
  assert.equal(eunomia.profiles[0], "domains/savings/customers.json");
});
