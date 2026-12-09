/**
 * Every package's test command passes its file patterns to Node quoted.
 *
 * pnpm runs package scripts through a shell. An unquoted pattern such as
 * src/**\/*.test.ts is expanded by `sh` first, and `sh` has no `**` (any
 * depth): it reads it as src/*\/*.test.ts, exactly one folder down. Whenever
 * that finds files, Node gets the shell's shorter list, and test files two
 * or more folders down never run, with nothing to say so. Quoted, the
 * pattern reaches Node unchanged, and Node's own glob matches every depth.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const WORKSPACE = fileURLToPath(new URL("..", import.meta.url));

function packageDirs() {
  return ["apps", "packages"].flatMap((group) =>
    readdirSync(join(WORKSPACE, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(group, entry.name)),
  );
}

/** The parts of a command that contain a wildcard but sit outside quotes. */
export function unquotedPatterns(command) {
  const outsideQuotes = command.replace(/"[^"]*"|'[^']*'/g, " ");
  return outsideQuotes.split(/\s+/).filter((word) => word.includes("*"));
}

test("unquotedPatterns finds bare wildcards and ignores quoted ones", () => {
  assert.deepEqual(unquotedPatterns("node --test src/**/*.test.ts"), ["src/**/*.test.ts"]);
  assert.deepEqual(unquotedPatterns('node --test "src/**/*.test.ts"'), []);
  assert.deepEqual(unquotedPatterns("node --test 'app/**/*.test.ts'"), []);
  assert.deepEqual(unquotedPatterns("node --test ./scripts/a.test.mjs"), []);
});

test("every package's test command quotes its file patterns", () => {
  const unquoted = [];
  for (const dir of packageDirs()) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(WORKSPACE, dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const command = manifest.scripts?.test;
    if (typeof command !== "string") continue;
    for (const pattern of unquotedPatterns(command)) unquoted.push(`${dir}: ${pattern}`);
  }
  assert.deepEqual(
    unquoted,
    [],
    'quote these patterns in the package\'s "test" script, for example \\"src/**/*.test.ts\\"',
  );
});
