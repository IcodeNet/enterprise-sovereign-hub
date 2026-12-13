/**
 * Tests for scripts/check-boundaries.mjs --check, the E01 layer boundary
 * check that CI runs on every pull request. Each test builds a small fake
 * tree laid out like eunomia/ in a temporary folder and runs the script on
 * it with --root, so the real code is never read or changed.
 *
 * Layers (see the lists at the top of the script): "core" is everything
 * scanned that is not domain code; packages/tools/ is savings code;
 * apps/api/src/domain/routers/councils.ts is councils code.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-boundaries.mjs", import.meta.url));

/** Writes `files` (path -> text) and the allow-list into a new temporary tree. */
function fakeTree(files, allowed = []) {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  const all = {
    ...files,
    "scripts/boundary-allowlist.json": JSON.stringify({ allowed }),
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
});
