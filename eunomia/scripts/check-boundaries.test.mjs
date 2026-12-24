/**
 * Tests for scripts/check-boundaries.mjs --check, the E01 layer boundary
 * check that CI runs on every pull request. Each test builds a small fake
 * tree laid out like eunomia/ in a temporary folder and runs the script on
 * it with --root, so the real code is never read or changed.
 *
 * Layers (see the lists at the top of the script): "core" is everything
 * scanned that is not domain code; packages/tools/ is savings code, except
 * packages/tools/src/kit.ts (the domain-neutral tool kit), which is core;
 * apps/api/src/domain/routers/councils.ts is councils code.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-boundaries.mjs", import.meta.url));

/**
 * Writes `files` (path -> text) and the allow-list into a new temporary tree.
 * `playerBaseline`, when given, is written as the Scenario Player's list of
 * known imports into Eunomia; left out, the tree has no such file.
 * `intoPlayerBaseline` is the same for the other direction (Eunomia's files
 * importing the player).
 */
function fakeTree(files, allowed = [], playerBaseline, intoPlayerBaseline) {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  const all = {
    ...files,
    "scripts/boundary-allowlist.json": JSON.stringify({ allowed }),
    ...(playerBaseline
      ? { "scripts/scenario-player-baseline.json": JSON.stringify({ imports: playerBaseline }) }
      : {}),
    ...(intoPlayerBaseline
      ? {
          "scripts/eunomia-into-player-baseline.json": JSON.stringify({
            imports: intoPlayerBaseline,
          }),
        }
      : {}),
  };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function check(root) {
  const run = spawnSync(process.execPath, [SCRIPT, "--check", "--root", root], {
    encoding: "utf8",
  });
  rmSync(root, { recursive: true, force: true });
  return run;
}

const SAVINGS_TOOL = "packages/tools/src/index.ts";
const COUNCILS_ROUTER = "apps/api/src/domain/routers/councils.ts";
const CORE_FILE = "apps/api/src/server.ts";
const CORE_HELPER = "apps/api/src/core-helper.ts";

const base = {
  [SAVINGS_TOOL]: "export const savingsTool = 1;\n",
  [COUNCILS_ROUTER]: "export const councilsRouter = 2;\n",
  [CORE_HELPER]: "export const helper = 3;\n",
};

test("a tree with no cross-layer imports passes", () => {
  const run = check(fakeTree({ ...base, [CORE_FILE]: "export const x = 1;\n" }));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /boundaries ok: 0 known/);
});

test("a new core->domain import fails and says not to grow the allow-list", () => {
  const run = check(
    fakeTree({
      ...base,
      [CORE_FILE]: 'import { savingsTool } from "../../../packages/tools/src/index.js";\n',
    }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /NEW core->domain import \(not allowed\): apps\/api\/src\/server\.ts -> packages\/tools\/src\/index\.ts/,
  );
  assert.match(run.stderr, /Do not add the pair to scripts\/boundary-allowlist\.json/);
  assert.match(run.stderr, /13-e01-extraction-plan\.md/);
});

test("a comment before the path does not hide an import, static or dynamic", () => {
  const run = check(
    fakeTree({
      ...base,
      [CORE_FILE]:
        'const later = await import(/* chunk: "tools" */ "../../../packages/tools/src/index.js");\n',
      [CORE_HELPER]:
        'import { councilsRouter } from /* shared type */ "./domain/routers/councils.js";\n' +
        "export const helper = 3;\n",
    }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /NEW core->domain import \(not allowed\): apps\/api\/src\/server\.ts -> packages\/tools\/src\/index\.ts/,
  );
  assert.match(
    run.stderr,
    /NEW core->domain import \(not allowed\): apps\/api\/src\/core-helper\.ts -> apps\/api\/src\/domain\/routers\/councils\.ts/,
  );
});

test("a core->domain import already on the allow-list passes", () => {
  const run = check(
    fakeTree(
      {
        ...base,
        [CORE_FILE]: 'import { savingsTool } from "../../../packages/tools/src/index.js";\n',
      },
      [`${CORE_FILE} -> ${SAVINGS_TOOL}`],
    ),
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /boundaries ok: 1 known/);
});

test("an allow-list entry whose import is gone fails, so the list only shrinks", () => {
  const run = check(
    fakeTree({ ...base, [CORE_FILE]: "export const x = 1;\n" }, [
      `${CORE_FILE} -> ${SAVINGS_TOOL}`,
    ]),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /allow-list entry no longer needed, delete it: apps\/api\/src\/server\.ts -> packages\/tools\/src\/index\.ts/,
  );
});

test("the tool kit inside packages/tools is core: importing it passes, and it may not import savings code", () => {
  const kit = "packages/tools/src/kit.ts";
  const ok = check(
    fakeTree({
      ...base,
      [kit]: "export const kitThing = 4;\n",
      [CORE_FILE]: 'import { kitThing } from "@eunomia/tools/kit";\n',
    }),
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /boundaries ok: 0 known/);
  const bad = check(
    fakeTree({
      ...base,
      [kit]: 'import { savingsTool } from "./index.js";\n',
    }),
  );
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /packages\/tools\/src\/kit\.ts -> packages\/tools\/src\/index\.ts/);
});

test("domain code importing core passes", () => {
  const run = check(
    fakeTree({
      ...base,
      [SAVINGS_TOOL]:
        'import { helper } from "../../../apps/api/src/core-helper.js";\nexport const savingsTool = helper;\n',
      [CORE_FILE]: "export const x = 1;\n",
    }),
  );
  assert.equal(run.status, 0, run.stderr);
});

test("one domain importing another domain's code fails", () => {
  const run = check(
    fakeTree({
      ...base,
      [SAVINGS_TOOL]:
        'import { councilsRouter } from "../../../apps/api/src/domain/routers/councils.js";\nexport const savingsTool = councilsRouter;\n',
      [CORE_FILE]: "export const x = 1;\n",
    }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /domain->domain import: packages\/tools\/src\/index\.ts:1 -> apps\/api\/src\/domain\/routers\/councils\.ts/,
  );
  // Points at the section that states the rule, not section 1 (which only defines the layers).
  assert.match(run.stderr, /section 3, the "PR 1 done" note/);
  assert.doesNotMatch(run.stderr, /section 1\./);
});

/** Runs the script with raw arguments (no fake tree). */
function runWith(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

test("--root with a folder that does not exist exits 2 with one plain line", () => {
  const missing = join(tmpdir(), "boundaries-no-such-folder-71");
  const run = runWith(["--check", "--root", missing]);
  assert.equal(run.status, 2);
  assert.equal(run.stderr.trim().split("\n").length, 1, run.stderr);
  assert.match(run.stderr, /--root folder not found/);
  assert.doesNotMatch(run.stderr, /\bat \S+:\d+:\d+/); // no stack trace
  assert.equal(run.stdout, "");
});

test("--root with no value exits 2 and does not fall back to the real tree", () => {
  for (const args of [
    ["--check", "--root"],
    ["--root", "--check"],
  ]) {
    const run = runWith(args);
    assert.equal(run.status, 2, args.join(" "));
    assert.equal(run.stderr.trim().split("\n").length, 1, run.stderr);
    assert.match(run.stderr, /--root needs a folder/);
    assert.doesNotMatch(run.stdout, /boundaries ok/);
  }
});

/** One plain line on stderr, exit 2, nothing checked. */
function assertUsageError(run, pattern, label) {
  assert.equal(run.status, 2, `${label}: ${run.stderr}`);
  assert.equal(run.stderr.trim().split("\n").length, 1, run.stderr);
  assert.match(run.stderr, pattern, label);
  assert.doesNotMatch(run.stderr, /\bat \S+:\d+:\d+/, label); // no stack trace
  assert.doesNotMatch(run.stdout, /boundaries ok/, label);
}

test("--root=<value>: empty or missing folder exits 2", () => {
  assertUsageError(runWith(["--check", "--root="]), /--root needs a folder/, "--root=");
  const missing = join(tmpdir(), "boundaries-no-such-folder-71");
  assertUsageError(
    runWith(["--check", `--root=${missing}`]),
    /--root folder not found/,
    "--root=<missing>",
  );
});

test("--root=<folder> checks that folder", () => {
  const root = fakeTree({ ...base, [CORE_FILE]: "export const x = 1;\n" });
  const run = spawnSync(process.execPath, [SCRIPT, "--check", `--root=${root}`], {
    encoding: "utf8",
  });
  rmSync(root, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /boundaries ok: 0 known/); // the real tree has 48
});

test("--root pointing at a file says it is not a folder", () => {
  const root = fakeTree({ ...base });
  const file = join(root, CORE_HELPER);
  for (const args of [
    ["--check", "--root", file],
    ["--check", `--root=${file}`],
  ]) {
    assertUsageError(runWith(args), /--root is not a folder/, args.join(" "));
  }
  rmSync(root, { recursive: true, force: true });
});

test("an unknown argument exits 2 instead of being ignored", () => {
  for (const args of [["--chek"], ["--check", "--roots", "x"], ["--check", "extra"]]) {
    assertUsageError(runWith(args), /unknown argument/, args.join(" "));
  }
});

test("the domain->domain message points at a section of doc 13 that states the rule", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const ref = /See \$\{PLAN\}, section 3, the "PR 1 done" note \(third rule\)/;
  assert.match(script, ref, "the message's reference changed; update this test and doc 13");
  const plan = readFileSync(
    fileURLToPath(new URL("../docs/industrialisation/13-e01-extraction-plan.md", import.meta.url)),
    "utf8",
  );
  // Section 3 runs from its heading to section 4's heading.
  const section3 = plan.slice(plan.indexOf("\n## 3."), plan.indexOf("\n## 4."));
  assert.ok(section3.length > 0, "doc 13 has no section 3");
  const note = section3.slice(section3.indexOf("**PR 1 done"));
  assert.ok(note.startsWith("**PR 1 done"), 'section 3 has no "PR 1 done" note');
  const rules = note.split("\n").filter((l) => l.startsWith("- "));
  assert.ok(rules.length >= 3, "the note lists fewer than three rules");
  assert.match(rules[2], /one domain importing another domain's code/);
  assert.match(rules[2], /no allow-list/);
});

/** Whether a layer list holds a path (an entry ending in "/" is a whole folder). */
const listed = (list, rel) => list.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p));

/** The paths in one of the script's layer lists (`const NAME = [ "...", ... ];`). */
function layerList(script, name) {
  const block = script.match(new RegExp(`const ${name} = \\[([^\\]]*)\\];`));
  assert.ok(block, `check-boundaries.mjs has no ${name} list`);
  return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("every file the web page loads by name from chat/features/ is listed as domain code", () => {
  // The chat page loads a domain feature by its name (E01 PR 6), so no import
  // line names these files and the check cannot see that edge. Listing each one
  // as domain code keeps its own imports checked and keeps core code out of it.
  // Being named somewhere in the script is not enough (issue #89): the file
  // must sit in a domain list (savings or councils) and not be carved out as
  // core, the same order the script's layerOf uses.
  const repo = join(dirname(SCRIPT), "..");
  const folder = "apps/web/app/chat/features";
  const script = readFileSync(SCRIPT, "utf8");
  const coreInsideDomain = layerList(script, "CORE_INSIDE_DOMAIN");
  const domain = [...layerList(script, "SAVINGS"), ...layerList(script, "COUNCILS")];
  const files = readdirSync(join(repo, folder)).filter((name) => !/\.test\.tsx?$/.test(name));
  assert.ok(files.length > 0);
  for (const name of files) {
    const rel = `${folder}/${name}`;
    assert.ok(!listed(coreInsideDomain, rel), `${rel} is listed as core (CORE_INSIDE_DOMAIN)`);
    assert.ok(listed(domain, rel), `${rel} is not listed as savings or councils code`);
  }
  // The JSON inventory agrees: the script itself puts the goal screens in the savings layer.
  const inventory = JSON.parse(
    spawnSync(process.execPath, [SCRIPT, "--json"], { encoding: "utf8" }).stdout,
  );
  const goals = inventory.edges.find((e) => e.from === `${folder}/goals.tsx`);
  assert.equal(goals?.fromLayer, "savings", `${folder}/goals.tsx is not in the savings layer`);
});

// The Scenario Player: a separate check on imports between the player's files
// and the rest of Eunomia, in both directions, each with its own baseline. It
// fails on a new import and on a baseline entry that is gone, and it does not
// change the core/domain check above.
const PLAYER_API = "apps/api/src/dev/labels.ts";
const PLAYER_WEB = "apps/web/app/chat/scenario-player/ScenarioPlayer.tsx";
const PLAYER_MODEL = "apps/web/app/chat/scenario-player/scenario-player.ts";
const WEB_API = "apps/web/app/chat/model/api.ts";
const playerBase = {
  ...base,
  [WEB_API]: "export const api = 5;\n",
  [PLAYER_MODEL]: "export const play = 6;\n",
};

test("a new import from a Scenario Player file into Eunomia fails", () => {
  const run = check(
    fakeTree({
      ...playerBase,
      [PLAYER_API]: 'import { helper } from "../core-helper.js";\nexport const labels = helper;\n',
    }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /NEW Scenario Player import into Eunomia \(not allowed\): apps\/api\/src\/dev\/labels\.ts -> apps\/api\/src\/core-helper\.ts/,
  );
  assert.match(run.stderr, /scenario-player-contract\.md/);
  assert.match(run.stderr, /Do not add the pair to scripts\/scenario-player-baseline\.json/);
  // It is not a core->domain import: both files are core for that check.
  assert.doesNotMatch(run.stderr, /core->domain/);
});

test("a Scenario Player import already in the baseline passes", () => {
  const run = check(
    fakeTree(
      {
        ...playerBase,
        [PLAYER_WEB]: 'import { api } from "../model/api.js";\nexport const p = api;\n',
      },
      [],
      [`${PLAYER_WEB} -> ${WEB_API}`],
    ),
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /scenario player ok: 1 known imports into Eunomia, none new/);
});

test("a baseline entry whose import is gone fails, so the list only shrinks", () => {
  const run = check(
    fakeTree(
      { ...playerBase, [PLAYER_WEB]: "export const p = 1;\n" },
      [],
      [`${PLAYER_WEB} -> ${WEB_API}`],
    ),
  );
  assert.equal(run.status, 1, run.stdout);
  assert.match(
    run.stderr,
    /Scenario Player baseline entry whose import is gone \(delete it\): apps\/web\/app\/chat\/scenario-player\/ScenarioPlayer\.tsx -> apps\/web\/app\/chat\/model\/api\.ts/,
  );
});

test("imports inside the Scenario Player are not counted", () => {
  const run = check(
    fakeTree({
      ...playerBase,
      [PLAYER_WEB]: 'import { play } from "./scenario-player.js";\nexport const p = play;\n',
    }),
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /scenario player ok: 0 known/);
  assert.match(run.stdout, /eunomia into scenario player ok: 0 known/);
});

// The other direction (issue #209): Eunomia's own files importing the player.
const CORE_INTO_PLAYER =
  'import { play } from "../../web/app/chat/scenario-player/scenario-player.js";\nexport const x = play;\n';

test("a new import from Eunomia into a Scenario Player file fails", () => {
  const run = check(fakeTree({ ...playerBase, [CORE_FILE]: CORE_INTO_PLAYER }));
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /NEW Eunomia import of Scenario Player code \(not allowed\): apps\/api\/src\/server\.ts -> apps\/web\/app\/chat\/scenario-player\/scenario-player\.ts/,
  );
  assert.match(run.stderr, /Do not add the pair to scripts\/eunomia-into-player-baseline\.json/);
  // Neither of the other checks is affected.
  assert.doesNotMatch(run.stderr, /core->domain|NEW Scenario Player import into Eunomia/);
});

test("an import from Eunomia into the player already in its baseline passes", () => {
  const run = check(
    fakeTree({ ...playerBase, [CORE_FILE]: CORE_INTO_PLAYER }, [], undefined, [
      `${CORE_FILE} -> ${PLAYER_MODEL}`,
    ]),
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /eunomia into scenario player ok: 1 known imports of the player/);
});

test("an Eunomia-into-player baseline entry whose import is gone fails", () => {
  const run = check(
    fakeTree({ ...playerBase, [CORE_FILE]: "export const x = 1;\n" }, [], undefined, [
      `${CORE_FILE} -> ${PLAYER_MODEL}`,
    ]),
  );
  assert.equal(run.status, 1, run.stdout);
  assert.match(
    run.stderr,
    /Eunomia-into-player baseline entry whose import is gone \(delete it\): apps\/api\/src\/server\.ts -> apps\/web\/app\/chat\/scenario-player\/scenario-player\.ts/,
  );
});

/** A file at `rel` that imports the core helper by a relative path. */
function helperFrom(rel) {
  const depth = rel.split("/").length - 1;
  return `import { helper } from "${"../".repeat(depth)}apps/api/src/core-helper.js";\nexport const y = helper;\n`;
}

test("any new file in the web player folder, the developer routes and the mirror script are player code", () => {
  // The web folder is matched as a whole, so a new screen there is counted
  // without editing the script's list.
  const newScreen = "apps/web/app/chat/scenario-player/SomethingNew.tsx";
  const players = [
    newScreen,
    "apps/api/src/routes/dev-labels.ts",
    "apps/api/src/routes/dev-experiments.ts",
    "apps/api/src/routes/dev-questions.ts",
    "apps/api/src/routes/dev-rows.ts",
    "apps/api/src/routes/dev-error-analysis.ts",
    "apps/api/src/scripts/mirror-experiment.ts",
  ];
  const run = check(
    fakeTree({ ...base, ...Object.fromEntries(players.map((p) => [p, helperFrom(p)])) }),
  );
  assert.equal(run.status, 1);
  const lines = run.stderr
    .split("\n")
    .filter((l) => l.startsWith("NEW "))
    .sort();
  assert.deepEqual(
    lines,
    players
      .map((p) => `NEW Scenario Player import into Eunomia (not allowed): ${p} -> ${CORE_HELPER}`)
      .sort(),
  );
  // A developer route that is not the player (installation settings) is not counted.
  const other = check(
    fakeTree({
      ...base,
      "apps/api/src/routes/dev-installation.ts": helperFrom(
        "apps/api/src/routes/dev-installation.ts",
      ),
    }),
  );
  assert.equal(other.status, 0, other.stderr);
});

test("the fictional records system and the domain files in dev/ are not Scenario Player code", () => {
  const records = "apps/api/src/dev/records-server.ts";
  const savingsPlatform = "apps/api/src/dev/savings-platform.ts";
  const root = fakeTree({
    ...base,
    [records]: 'import { helper } from "../core-helper.js";\nexport const r = helper;\n',
    [savingsPlatform]: 'import { helper } from "../core-helper.js";\nexport const s = helper;\n',
    [PLAYER_API]: 'import { r } from "./records-server.js";\nexport const labels = r;\n',
  });
  const run = check(root);
  // Only the player's own import of the records system is a tie.
  assert.equal(run.status, 1);
  const lines = run.stderr.split("\n").filter((l) => l.startsWith("NEW "));
  assert.deepEqual(lines, [
    `NEW Scenario Player import into Eunomia (not allowed): ${PLAYER_API} -> ${records}`,
  ]);
});

test("the real tree's Scenario Player baselines hold every import it has today, both ways", () => {
  // Recorded with --write-player-baseline. If this fails, a new tie between
  // the player and Eunomia was added: remove it rather than growing a list.
  const repo = join(dirname(SCRIPT), "..");
  const inventory = JSON.parse(
    spawnSync(process.execPath, [SCRIPT, "--json"], { encoding: "utf8" }).stdout,
  );
  for (const [edges, file, count] of [
    ["scenarioPlayerEdges", "scenario-player-baseline.json", "scenarioPlayerFilePairsIntoEunomia"],
    [
      "eunomiaIntoScenarioPlayerEdges",
      "eunomia-into-player-baseline.json",
      "eunomiaFilePairsIntoScenarioPlayer",
    ],
  ]) {
    const today = [...new Set(inventory[edges].map((e) => `${e.from} -> ${e.to}`))];
    const baseline = JSON.parse(readFileSync(join(repo, "scripts", file), "utf8")).imports;
    assert.ok(today.length > 0, `${edges}: the real tree's Scenario Player files were not found`);
    assert.deepEqual(
      today.filter((k) => !baseline.includes(k)),
      [],
      file,
    );
    assert.equal(inventory.summary[count], today.length, count);
  }
});

test("no Eunomia file outside the owner-review three imports the installation helpers from the player", () => {
  // Issue #209: CLIENTS_DIR, installationId and shownPath moved to
  // apps/api/src/shared/installation-paths.ts. dev/labels.ts re-exports them
  // only for three files whose change needs the owner's review
  // (.github/CODEOWNERS). Any other file must import them from shared/.
  const repo = join(dirname(SCRIPT), "..");
  const ownerFiles = new Set([
    "apps/api/src/platform/tool-bindings.ts",
    "apps/api/src/domain/domain-pack.ts",
    "apps/api/src/routes/public-api.ts",
  ]);
  const inventory = JSON.parse(
    spawnSync(process.execPath, [SCRIPT, "--json"], { encoding: "utf8" }).stdout,
  );
  const helperNames =
    /\b(CLIENTS_DIR|installationId|shownPath|REPO_CLIENTS_DIR|clientsDirFromEnv)\b/;
  const offenders = [];
  for (const e of inventory.eunomiaIntoScenarioPlayerEdges) {
    if (e.to !== "apps/api/src/dev/labels.ts" || ownerFiles.has(e.from)) continue;
    const text = readFileSync(join(repo, e.from), "utf8");
    const statement = text.split("\n").slice(0, e.line).join("\n");
    const start = statement.lastIndexOf("import");
    if (helperNames.test(statement.slice(start))) offenders.push(`${e.from}:${e.line}`);
  }
  assert.deepEqual(offenders, []);
});
