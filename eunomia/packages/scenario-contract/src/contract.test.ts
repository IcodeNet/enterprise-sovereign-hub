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
 * a bare `import "x"`, and a dynamic `import("x")`.
 */
function importedPaths(text: string): string[] {
  const pattern =
    /\bfrom\s+["']([^"']+)["']|\bimport\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g;
  return [...text.matchAll(pattern)].map((found) => found[1] ?? found[2] ?? found[3]);
}

test("importedPaths finds static, bare and dynamic imports", () => {
  // Built from parts, so this file's own text does not name the paths it checks for.
  const scope = ["@", "eunomia"].join("");
  const up = "../../../";
  const text = [
    `import { a } from "${scope}/api";`,
    'export * from "./turn.js";',
    `import "${up}apps/api/src/x";`,
    `const later = await import("${scope}/web");`,
  ].join("\n");
  assert.deepEqual(importedPaths(text), [
    `${scope}/api`,
    "./turn.js",
    `${up}apps/api/src/x`,
    `${scope}/web`,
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
