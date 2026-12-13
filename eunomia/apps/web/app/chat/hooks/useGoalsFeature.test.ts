import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * `useGoalsFeature.ts` loads a domain feature by name from `../features/`, so
 * the bundler makes a chunk for every file in that folder the pattern matches.
 * A `.tsx` ending alone also matches `x.test.tsx` (issue #89); the
 * `webpackExclude` comment on the import keeps test files out. Next's build
 * uses webpack, which reads that comment as a regular expression tested
 * against each file's path in the folder (for example `./goals.tsx`).
 */
const SOURCE = readFileSync(path.resolve(import.meta.dirname, "useGoalsFeature.ts"), "utf8");

function excludePattern(): RegExp {
  const found = SOURCE.match(
    /import\(\s*\/\* webpackExclude: \/(.+?)\/ \*\/\s*`\.\.\/features\/\$\{name\}\.tsx`\s*\)/,
  );
  assert.ok(found, "the feature import has no webpackExclude comment right before its path");
  return new RegExp(found[1]);
}

test("the feature import leaves test files out of the bundle and keeps the feature files", () => {
  const exclude = excludePattern();
  for (const file of ["./goals.test.tsx", "./x.test.tsx", "goals.test.tsx"]) {
    assert.ok(exclude.test(file), `${file} would be bundled`);
  }
  for (const file of ["./goals.tsx", "./latest.tsx", "./contest.tsx"]) {
    assert.ok(!exclude.test(file), `${file} would be left out`);
  }
});
