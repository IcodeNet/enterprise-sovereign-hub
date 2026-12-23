/**
 * Keeps the contract types and their document in step: every outcome and
 * every attribute the widget reads is explained in
 * docs/scenario-player-contract.md, the pinned version is the one the
 * document names, and no file here imports a Eunomia package.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import {
  GENAI_CONVENTIONS,
  TURN_CONTRACT_VERSION,
  TURN_OUTCOMES,
  WIDGET_ATTRIBUTES,
} from "./index.js";

const DOC = readFileSync(
  join(import.meta.dirname, "../../../docs/scenario-player-contract.md"),
  "utf8",
);

test("the document explains every outcome", () => {
  for (const outcome of TURN_OUTCOMES) assert.match(DOC, new RegExp(`\`${outcome}\``), outcome);
});

test("the document lists every attribute the widget reads", () => {
  for (const name of Object.keys(WIDGET_ATTRIBUTES))
    assert.ok(DOC.includes(`\`${name}\``), `${name} is not in the document`);
});

test("the document names the pinned conventions version and the contract version", () => {
  assert.ok(DOC.includes(`v${GENAI_CONVENTIONS.version}`));
  assert.ok(DOC.includes(TURN_CONTRACT_VERSION));
});

/**
 * Every module path a file names: `import … from "x"`, `export … from "x"`,
 * a bare `import "x"`, a dynamic `import("x")` (also with backticks), and
 * `require("x")` (also as `import x = require("x")`). A path built at run
 * time is judged by the part written before its first variable (issue #205).
 * A comment before the path does not hide it.
 */
function importedPaths(text: string): string[] {
  // Spaces, line breaks and comments may stand before the path. A block
  // comment ends at its first star-slash and cannot run on past it.
  const gap = String.raw`(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n)`;
  const pattern = new RegExp(
    String.raw`\bfrom${gap}+(["'])(.+?)\1|\bimport${gap}+(["'])(.+?)\3` +
      String.raw`|\b(?:import|require)${gap}*\(${gap}*(["'\`])(.+?)\5`,
    "g",
  );
  return [...text.matchAll(pattern)].map((found) => found[2] ?? found[4] ?? found[6]);
}

test("importedPaths finds static, bare, dynamic and require imports", () => {
  // Built from parts, so this file's own text does not name the paths it checks for.
  const scope = ["@", "eunomia"].join("");
  const up = "../../../";
  const tick = "`";
  const text = [
    `import { a } from "${scope}/api";`,
    'export * from "./turn.js";',
    `import "${up}apps/api/src/x";`,
    `const later = await import("${scope}/web");`,
    `const ticked = await import(${tick}${scope}/client${tick});`,
    `const required = require('${up}apps/web/y');`,
    `import legacy = require("${scope}/policy");`,
    `const chunk = await import(/* chunk: "pipeline" */ "${scope}/pipeline");`,
    `import { b } from /* shared type */ "${scope}/types";`,
    `import // a note on its own line\n  "${scope}/side-effect";`,
  ].join("\n");
  assert.deepEqual(importedPaths(text), [
    `${scope}/api`,
    "./turn.js",
    `${up}apps/api/src/x`,
    `${scope}/web`,
    `${scope}/client`,
    `${up}apps/web/y`,
    `${scope}/policy`,
    `${scope}/pipeline`,
    `${scope}/types`,
    `${scope}/side-effect`,
  ]);
});

test("no file in this package, at any depth, imports a Eunomia package", () => {
  const packageDir = resolve(import.meta.dirname, "..");
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" }).filter(
    (name) => /\.(ts|tsx|js|mjs|cjs)$/.test(name),
  );
  assert.ok(files.length > 0, "no source files found");
  for (const name of files) {
    const file = join(import.meta.dirname, name);
    for (const target of importedPaths(readFileSync(file, "utf8"))) {
      assert.ok(!target.startsWith("@eunomia/"), `${name} imports ${target}`);
      if (target.startsWith(".")) {
        // A relative path may not leave this package (for example into apps/api).
        const outside = relative(packageDir, resolve(dirname(file), target)).startsWith("..");
        assert.ok(!outside, `${name} imports ${target}, outside the package`);
      }
    }
  }
});
