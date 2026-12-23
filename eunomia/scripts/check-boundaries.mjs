#!/usr/bin/env node
/**
 * Layer boundary check for E01 (platform extraction and modularisation).
 *
 * Three layers (docs/installation-extraction.md):
 *   core      the same for every platform and domain
 *   savings   code that exists only for the savings domain
 *   councils  code that exists only for the councils domain
 * (A fourth layer, the installation, is data only: clients/<id>/*.json.)
 *
 * What it does: reads every import in the shipped (non-test) TypeScript of the
 * API, the web app and the packages, works out which layer each file is in
 * (the lists below), and reports every import that crosses a layer the wrong
 * way. The one that matters: a CORE file importing from SAVINGS or COUNCILS
 * code. The core must not know a domain exists.
 *
 * Usage (from eunomia/):
 *   node scripts/check-boundaries.mjs            print the inventory
 *   node scripts/check-boundaries.mjs --json     the same, as JSON
 *   node scripts/check-boundaries.mjs --check    exit 1 if an import is not in
 *                                                scripts/boundary-allowlist.json,
 *                                                or if the list holds an entry
 *                                                that no longer exists (so the
 *                                                list can only shrink)
 *   node scripts/check-boundaries.mjs --write-allowlist
 *                                                write today's list (use once,
 *                                                then only delete entries)
 *   --root <folder>                              check another tree laid out
 *                                                like eunomia/ (used by the
 *                                                script's own test); also
 *                                                --root=<folder>. An empty value,
 *                                                a missing path, a file, or any
 *                                                unknown argument exits 2
 *
 * CI runs --check on every pull request (.github/workflows/eunomia-pr.yml).
 * The plan it serves: docs/industrialisation/13-e01-extraction-plan.md.
 *
 * A second, separate check covers the Scenario Player (the tool that plays
 * question sets through the assistant, labels the answers and scores runs;
 * docs/scenario-player-loop.md). It is planned to become its own product, so
 * its files are listed below as one more group, SCENARIO_PLAYER. Every import
 * from one of those files into the rest of Eunomia is a tie the move must cut.
 * Today's ties are recorded in scripts/scenario-player-baseline.json; --check
 * fails when a NEW one appears and when a recorded one has gone (delete its
 * entry in the same pull request), so the list only shrinks.
 * The other direction is checked the same way (issue #209): every import
 * from the rest of Eunomia into a player file is recorded in
 * scripts/eunomia-into-player-baseline.json, and --check fails on a new one
 * and on a recorded one that has gone.
 * The Scenario Player files still count as core for the check above.
 *   node scripts/check-boundaries.mjs --write-player-baseline
 *                                                write today's two Scenario
 *                                                Player lists (use once, then
 *                                                only delete entries)
 *
 * Imports are read with a regular expression, not a compiler, so a type-only
 * import counts the same as a value import. That is deliberate: a type from a
 * domain module is still a dependency on it.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Arguments. Anything not understood is a usage error: one plain line, exit 2,
// never a silent fall back to the real tree. "--root <folder>" and
// "--root=<folder>" both work; an empty value, a path that does not exist or a
// path that is a file (not a folder) is a usage error too.
const FLAGS = new Set(["--check", "--json", "--write-allowlist", "--write-player-baseline"]);
function usageError(message) {
  console.error(`check-boundaries: ${message}`);
  process.exit(2);
}
let rootValue;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (FLAGS.has(arg)) continue;
  if (arg === "--root" || arg.startsWith("--root=")) {
    if (rootValue !== undefined) usageError("--root given more than once");
    const value = arg === "--root" ? args[++i] : arg.slice("--root=".length);
    if (!value || value.startsWith("--"))
      usageError("--root needs a folder, e.g. --root ../some-tree");
    rootValue = value;
    continue;
  }
  usageError(
    `unknown argument: ${arg} (expected --check, --json, --write-allowlist, --write-player-baseline, --root <folder>)`,
  );
}
let ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (rootValue !== undefined) {
  ROOT = resolve(rootValue);
  if (!existsSync(ROOT)) usageError(`--root folder not found: ${ROOT}`);
  if (!statSync(ROOT).isDirectory()) usageError(`--root is not a folder: ${ROOT}`);
}
const ALLOWLIST = join(ROOT, "scripts", "boundary-allowlist.json");
const PLAYER_BASELINE = join(ROOT, "scripts", "scenario-player-baseline.json");
const INTO_PLAYER_BASELINE = join(ROOT, "scripts", "eunomia-into-player-baseline.json");

// Folders whose shipped code is scanned.
const SCAN = ["apps/api/src", "apps/web/app", "packages"];

// Code that exists only for one domain. Everything else scanned is core.
// A path ending in "/" means the whole folder.
const SAVINGS = [
  "packages/tools/",
  "packages/savings-engine/",
  "apps/api/src/goals/",
  "apps/api/src/domain/routers/savings.ts",
  "apps/api/src/dev/savings-platform.ts",
  "apps/web/app/api/goal/",
  "apps/web/app/chat/model/goal.ts",
  "apps/web/app/chat/hooks/useGoal.ts",
  "apps/web/app/chat/components/GoalCard.tsx",
  "apps/web/app/chat/components/GoalSuggestionRow.tsx",
  "apps/web/app/chat/features/goals.tsx",
];
// Core files that sit inside a domain folder above. Checked first, so they
// count as core: an import of them is not a coupling, and they must not
// import domain code themselves. The tool kit (E01 PR 5) is the
// domain-neutral plumbing of packages/tools, served as "@eunomia/tools/kit".
const CORE_INSIDE_DOMAIN = ["packages/tools/src/kit.ts"];
const COUNCILS = [
  "apps/api/src/domain/routers/councils.ts",
  "apps/api/src/dev/council-platform.ts",
];

// The Scenario Player: the files planned to move out of Eunomia into their own
// product (icode-hq plans/eunomia-components.md, "Suggested order", step 0).
// The web screens, with their model and hooks, all in one folder, so a new
// player file there is counted without editing this list; the API's developer
// tools (labels, experiments, failure kinds, scorecards, question library, the
// Langfuse mirror), the developer routes that serve them, the script that
// mirrors an experiment to Langfuse, and scoring (scored sets, rows from
// turns). Domain files in these folders (dev/savings-platform.ts,
// dev/council-platform.ts) keep their domain layer and are not part of the
// player.
const SCENARIO_PLAYER = [
  "apps/web/app/chat/scenario-player/",
  "apps/api/src/dev/",
  "apps/api/src/scoring/",
  "apps/api/src/routes/dev-labels.ts",
  "apps/api/src/routes/dev-experiments.ts",
  "apps/api/src/routes/dev-questions.ts",
  "apps/api/src/routes/dev-rows.ts",
  "apps/api/src/routes/dev-error-analysis.ts",
  "apps/api/src/scripts/mirror-experiment.ts",
  // The player's side of the seam: the turn and telemetry contracts
  // (docs/scenario-player-contract.md). It must import nothing from Eunomia.
  "packages/scenario-contract/",
];
// Files inside the folders above that are not the player. The fictional
// records system is a stand-in for a client's platform, used by the engine's
// own tools in development, so it stays with Eunomia.
const NOT_SCENARIO_PLAYER = ["apps/api/src/dev/records-server.ts"];

// Words that mark savings-only content, for the secondary "vocabulary" count.
const SAVINGS_WORDS =
  /\b(savings?|FSCS|ISA|notice account|fixed[- ]term|easy[- ]access|getFscsCoverage|getAccountDetails|getAvailableProducts|compareProducts|portfolio|hindsight)\b/gi;

const PACKAGE_DIRS = {
  "@eunomia/api": "apps/api",
  "@eunomia/web": "apps/web",
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".next" || name === "__golden__")
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      /\.(ts|tsx|mts)$/.test(name) &&
      !/\.test\.(ts|tsx|mts)$/.test(name) &&
      !name.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

const listHas = (list, rel) => list.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p));
const layerOf = (rel) => {
  const hit = (list) => listHas(list, rel);
  if (hit(CORE_INSIDE_DOMAIN)) return "core";
  if (hit(SAVINGS)) return "savings";
  if (hit(COUNCILS)) return "councils";
  return "core";
};

const isPlayer = (rel) =>
  layerOf(rel) === "core" && listHas(SCENARIO_PLAYER, rel) && !listHas(NOT_SCENARIO_PLAYER, rel);

function candidates(base) {
  const noExt = base.replace(/\.(js|jsx|mjs)$/, "");
  return [
    base,
    `${noExt}.ts`,
    `${noExt}.tsx`,
    `${noExt}.mts`,
    join(noExt, "index.ts"),
    join(base, "index.ts"),
  ];
}

function resolveSpecifier(spec, fromFile) {
  if (spec.startsWith(".")) {
    return candidates(resolve(dirname(fromFile), spec)).find(
      (c) => existsSync(c) && statSync(c).isFile(),
    );
  }
  const m = /^(@eunomia\/[^/]+)(?:\/(.*))?$/.exec(spec);
  if (!m) return undefined;
  const dir = join(ROOT, PACKAGE_DIRS[m[1]] ?? `packages/${m[1].slice("@eunomia/".length)}`);
  if (!m[2])
    return candidates(join(dir, "src", "index")).find((c) => existsSync(c) && statSync(c).isFile());
  // "@eunomia/api" exposes "./*.js" as "./src/*.ts"
  return candidates(join(dir, "src", m[2])).find((c) => existsSync(c) && statSync(c).isFile());
}

/**
 * What may stand between `from` (or `import`, or `import(`) and the quoted
 * path: spaces, line breaks and comments, so that an import with a comment
 * before its path (a bundler's chunk-name note, say) is still seen. A block
 * comment ends at its first star-slash and cannot run on past it, so a failed
 * match never reads code as part of a comment.
 */
const GAP = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)*`;
const IMPORT_RE = new RegExp(
  String.raw`(?:^|\n)\s*(?:import|export)\s[^;]*?from${GAP}["']([^"']+)["']` +
    String.raw`|(?:^|[^\w.])import${GAP}\(${GAP}["']([^"']+)["']${GAP}\)` +
    String.raw`|(?:^|\n)\s*import${GAP}["']([^"']+)["']`,
  "g",
);

const files = SCAN.flatMap((d) => (existsSync(join(ROOT, d)) ? walk(join(ROOT, d)) : []));
const edges = [];
const playerEdges = [];
const intoPlayerEdges = [];
let playerFiles = 0;
const vocab = new Map();
const layerFiles = { core: 0, savings: 0, councils: 0 };

for (const file of files) {
  const rel = relative(ROOT, file).split("\\").join("/");
  const fromLayer = layerOf(rel);
  layerFiles[fromLayer]++;
  const fromPlayer = isPlayer(rel);
  if (fromPlayer) playerFiles++;
  const text = readFileSync(file, "utf8");
  if (fromLayer === "core") {
    const n = text
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && (l.match(SAVINGS_WORDS) ?? []).length).length;
    if (n) vocab.set(rel, n);
  }
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2] ?? m[3];
    const target = resolveSpecifier(spec, file);
    if (!target) continue;
    const toRel = relative(ROOT, target).split("\\").join("/");
    const toLayer = layerOf(toRel);
    const line = text.slice(0, m.index + m[0].indexOf(spec)).split("\n").length;
    if (fromPlayer && !isPlayer(toRel)) playerEdges.push({ from: rel, line, to: toRel });
    if (!fromPlayer && isPlayer(toRel)) intoPlayerEdges.push({ from: rel, line, to: toRel });
    if (toLayer === fromLayer) continue;
    edges.push({
      from: rel,
      line,
      to: toRel,
      fromLayer,
      toLayer,
      kind: `${fromLayer}->${toLayer}`,
    });
  }
}

const byKind = {};
for (const e of edges) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
const coreToDomain = edges.filter((e) => e.fromLayer === "core");
const key = (e) => `${e.from} -> ${e.to}`;
const keys = [...new Set(coreToDomain.map(key))].sort();

const playerKeys = [...new Set(playerEdges.map(key))].sort();
const intoPlayerKeys = [...new Set(intoPlayerEdges.map(key))].sort();

if (process.argv.includes("--write-player-baseline")) {
  writeFileSync(
    PLAYER_BASELINE,
    `${JSON.stringify(
      {
        _note:
          "Imports from the Scenario Player's files into the rest of Eunomia, recorded on the day the check began. Checked by scripts/check-boundaries.mjs --check, which fails on any import not listed here. Each pull request that moves the player behind its contract (docs/scenario-player-contract.md) deletes the entries it cuts; never add one.",
        imports: playerKeys,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    INTO_PLAYER_BASELINE,
    `${JSON.stringify(
      {
        _note:
          "Imports from the rest of Eunomia into the Scenario Player's files (the other direction from scripts/scenario-player-baseline.json), recorded on the day the check began (issue #209). Checked by scripts/check-boundaries.mjs --check, which fails on any import not listed here and on any entry whose import has gone. Each pull request that cuts one deletes its entry; never add one.",
        imports: intoPlayerKeys,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`wrote ${playerKeys.length} entries to ${relative(ROOT, PLAYER_BASELINE)}`);
  console.log(`wrote ${intoPlayerKeys.length} entries to ${relative(ROOT, INTO_PLAYER_BASELINE)}`);
  process.exit(0);
}

if (process.argv.includes("--write-allowlist")) {
  writeFileSync(
    ALLOWLIST,
    `${JSON.stringify(
      {
        _note:
          "Core files that may still import domain-specific code. Checked by scripts/check-boundaries.mjs --check. This list may only shrink: delete an entry when its import is removed; never add one.",
        allowed: keys,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`wrote ${keys.length} entries to ${relative(ROOT, ALLOWLIST)}`);
  process.exit(0);
}

const summary = {
  files: layerFiles,
  crossLayerImports: byKind,
  coreToDomainImportLines: coreToDomain.length,
  coreToDomainFilePairs: keys.length,
  coreFilesImportingDomain: new Set(coreToDomain.map((e) => e.from)).size,
  domainModulesImportedByCore: new Set(coreToDomain.map((e) => e.to)).size,
  coreFilesWithSavingsVocabulary: vocab.size,
  coreLinesWithSavingsVocabulary: [...vocab.values()].reduce((a, b) => a + b, 0),
  scenarioPlayerFiles: playerFiles,
  scenarioPlayerImportLinesIntoEunomia: playerEdges.length,
  scenarioPlayerFilePairsIntoEunomia: playerKeys.length,
  eunomiaModulesImportedByScenarioPlayer: new Set(playerEdges.map((e) => e.to)).size,
  eunomiaImportLinesIntoScenarioPlayer: intoPlayerEdges.length,
  eunomiaFilePairsIntoScenarioPlayer: intoPlayerKeys.length,
  scenarioPlayerModulesImportedByEunomia: new Set(intoPlayerEdges.map((e) => e.to)).size,
};

if (process.argv.includes("--check")) {
  const allowed = new Set(JSON.parse(readFileSync(ALLOWLIST, "utf8")).allowed);
  const added = keys.filter((k) => !allowed.has(k));
  const stale = [...allowed].filter((k) => !keys.includes(k));
  const domainToOther = edges.filter((e) => e.fromLayer !== "core" && e.toLayer !== "core");
  const PLAN = "docs/industrialisation/13-e01-extraction-plan.md";
  for (const k of added) console.error(`NEW core->domain import (not allowed): ${k}`);
  if (added.length)
    console.error(
      [
        "  What to do: remove the import. Move what the core file needs into core code, or have",
        "  the domain register itself with the core, so the core never names the domain.",
        "  Do not add the pair to scripts/boundary-allowlist.json: that list only shrinks. If the",
        "  import truly cannot be avoided yet, split the pull request or ask the owner in it.",
        `  See ${PLAN}, sections 3 and 4.`,
      ].join("\n"),
    );
  for (const k of stale) console.error(`allow-list entry no longer needed, delete it: ${k}`);
  if (stale.length)
    console.error(
      [
        "  What to do: delete the line(s) above from scripts/boundary-allowlist.json in this",
        "  pull request, so the list keeps shrinking and the import cannot quietly come back.",
        `  See ${PLAN}, section 3 (PR 1).`,
      ].join("\n"),
    );
  for (const e of domainToOther)
    console.error(`domain->domain import: ${e.from}:${e.line} -> ${e.to}`);
  if (domainToOther.length)
    console.error(
      [
        "  What to do: one domain must not use another domain's code (savings and councils stay",
        "  apart). Move the shared part into core code. There is no allow-list for this.",
        `  See ${PLAN}, section 3, the "PR 1 done" note (third rule).`,
      ].join("\n"),
    );
  // The Scenario Player: fail only on a new import into Eunomia. A missing
  // baseline file counts as an empty list.
  const baseline = new Set(
    existsSync(PLAYER_BASELINE) ? JSON.parse(readFileSync(PLAYER_BASELINE, "utf8")).imports : [],
  );
  const playerAdded = playerKeys.filter((k) => !baseline.has(k));
  const playerGone = [...baseline].filter((k) => !playerKeys.includes(k));
  for (const k of playerAdded)
    console.error(`NEW Scenario Player import into Eunomia (not allowed): ${k}`);
  if (playerAdded.length)
    console.error(
      [
        "  What to do: the Scenario Player is becoming its own product, so it must not take on new",
        "  ties to Eunomia's code. Use the turn contract (packages/scenario-contract,",
        "  docs/scenario-player-contract.md) or move the shared part into the player's own files.",
        "  Do not add the pair to scripts/scenario-player-baseline.json: that list only shrinks.",
      ].join("\n"),
    );
  for (const k of playerGone)
    console.error(`Scenario Player baseline entry whose import is gone (delete it): ${k}`);
  if (playerGone.length)
    console.error(
      "  What to do: delete these entries from scripts/scenario-player-baseline.json in the same\n" +
        "  pull request that cut the import, so the list only shrinks and the tie cannot come back unseen.",
    );
  // The other direction: Eunomia's own files importing the player. The same
  // rules, with its own baseline (issue #209).
  const intoBaseline = new Set(
    existsSync(INTO_PLAYER_BASELINE)
      ? JSON.parse(readFileSync(INTO_PLAYER_BASELINE, "utf8")).imports
      : [],
  );
  const intoAdded = intoPlayerKeys.filter((k) => !intoBaseline.has(k));
  const intoGone = [...intoBaseline].filter((k) => !intoPlayerKeys.includes(k));
  for (const k of intoAdded)
    console.error(`NEW Eunomia import of Scenario Player code (not allowed): ${k}`);
  if (intoAdded.length)
    console.error(
      [
        "  What to do: Eunomia must not come to depend on the Scenario Player, which is leaving to",
        "  become its own product. Move what the file needs out of the player into Eunomia's own",
        "  code (as issue #209 did with shared/installation-paths.ts). Importing its contract,",
        "  @eunomia/scenario-contract, does not help yet: that package is player code too, so this",
        "  check refuses it as well.",
        "  Do not add the pair to scripts/eunomia-into-player-baseline.json: that list only shrinks.",
      ].join("\n"),
    );
  for (const k of intoGone)
    console.error(`Eunomia-into-player baseline entry whose import is gone (delete it): ${k}`);
  if (intoGone.length)
    console.error(
      "  What to do: delete these entries from scripts/eunomia-into-player-baseline.json in the same\n" +
        "  pull request that cut the import, so the list only shrinks and the tie cannot come back unseen.",
    );
  if (
    added.length ||
    stale.length ||
    domainToOther.length ||
    playerAdded.length ||
    playerGone.length ||
    intoAdded.length ||
    intoGone.length
  )
    process.exit(1);
  console.log(`boundaries ok: ${keys.length} known core->domain pairs, none new`);
  console.log(`scenario player ok: ${playerKeys.length} known imports into Eunomia, none new`);
  console.log(
    `eunomia into scenario player ok: ${intoPlayerKeys.length} known imports of the player, none new`,
  );
  process.exit(0);
}

if (process.argv.includes("--json")) {
  console.log(
    JSON.stringify(
      {
        summary,
        edges,
        scenarioPlayerEdges: playerEdges,
        eunomiaIntoScenarioPlayerEdges: intoPlayerEdges,
        vocabulary: Object.fromEntries(vocab),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log("SUMMARY");
console.log(JSON.stringify(summary, null, 2));
console.log("\nCORE -> DOMAIN IMPORTS (file:line -> target)");
for (const e of coreToDomain.sort(
  (a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from),
))
  console.log(`  [${e.toLayer}] ${e.from}:${e.line} -> ${e.to}`);
console.log("\nDOMAIN -> OTHER-LAYER IMPORTS");
for (const e of edges.filter((x) => x.fromLayer !== "core"))
  console.log(`  [${e.kind}] ${e.from}:${e.line} -> ${e.to}`);
console.log("\nSCENARIO PLAYER -> REST OF EUNOMIA IMPORTS (file:line -> target)");
for (const e of playerEdges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line))
  console.log(`  ${e.from}:${e.line} -> ${e.to}`);
console.log("\nREST OF EUNOMIA -> SCENARIO PLAYER IMPORTS (file:line -> target)");
for (const e of intoPlayerEdges.sort((a, b) => a.from.localeCompare(b.from) || a.line - b.line))
  console.log(`  ${e.from}:${e.line} -> ${e.to}`);
console.log("\nSAVINGS VOCABULARY IN CORE FILES (lines, top 15)");
for (const [f, n] of [...vocab.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15))
  console.log(`  ${n}\t${f}`);
