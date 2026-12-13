import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  buildGateManifest,
  collectImportedFiles,
  describeManifestDrift,
  hashText,
  importSpecifiers,
  serialiseGateManifest,
  type GateManifestSpec,
} from "./gate-manifest.js";
import { withTempDir } from "./test-temp-dir.js";

/**
 * A small stand-in for the repository: an evals entry point that imports a
 * local file, a workspace package by subpath and by main file, a type-only
 * import (not loaded), a third-party package (pinned by the lockfile, not
 * followed) and a data file read at run time.
 */
const FIXTURE: Record<string, string> = {
  "package.json": '{ "name": "root" }\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "apps/api/package.json": '{ "name": "@x/api", "exports": { "./*.js": "./src/*.ts" } }\n',
  "apps/api/src/server.ts":
    'import { rule } from "./rule.js";\nexport const buildApp = () => rule;\n',
  "apps/api/src/rule.ts": "export const rule = 1;\n",
  "apps/api/src/types-only.ts": "export interface T { a: number }\n",
  "apps/api/src/unused.ts": "export const unused = true;\n",
  "packages/tools/package.json": '{ "name": "@x/tools", "main": "./src/index.ts" }\n',
  "packages/tools/src/index.ts": 'export * from "./store.js";\n',
  "packages/tools/src/store.ts": "export const store = [];\n",
  "packages/evals/src/gate.ts": [
    'import { readFileSync } from "node:fs";',
    'import fastify from "fastify";',
    'import type { T } from "@x/api/types-only.js";',
    "import {",
    "  buildApp,",
    '} from "@x/api/server.js";',
    'import { store } from "@x/tools";',
    'import "./side-effect.js";',
    "/**",
    ' * import { unused } from "@x/api/unused.js";  (example in a comment: not an import)',
    " */",
    'const later = () => import("./later.js");',
    "",
  ].join("\n"),
  "packages/evals/src/side-effect.ts": "export {};\n",
  "packages/evals/src/later.ts": "export const later = 2;\n",
  "domains/demo/pack.json": '{ "intents": ["balance"] }\n',
};

async function writeFixture(root: string): Promise<void> {
  for (const [path, content] of Object.entries(FIXTURE)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
}

function fixtureSpec(root: string): GateManifestSpec {
  return {
    root,
    entryPoints: ["packages/evals/src/gate.ts"],
    workspacePackages: { "@x/api": "apps/api", "@x/tools": "packages/tools" },
    dataFiles: [{ path: "domains/demo/pack.json", reason: "the domain pack" }],
    configFiles: [{ path: "pnpm-lock.yaml", reason: "third-party versions" }],
    details: { settings: { minPassRate: 0.9 } },
  };
}

test("importSpecifiers reads value imports and skips type-only imports and comments", () => {
  const found = importSpecifiers(FIXTURE["packages/evals/src/gate.ts"] as string);
  assert.deepEqual(found.sort(), [
    "./later.js",
    "./side-effect.js",
    "@x/api/server.js",
    "@x/tools",
    "fastify",
    "node:fs",
  ]);
});

test("collectImportedFiles follows local and workspace imports, and nothing else", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const spec = fixtureSpec(root);
    assert.deepEqual(collectImportedFiles(root, spec.entryPoints, spec.workspacePackages), [
      "apps/api/src/rule.ts",
      "apps/api/src/server.ts",
      "packages/evals/src/gate.ts",
      "packages/evals/src/later.ts",
      "packages/evals/src/side-effect.ts",
      "packages/tools/src/index.ts",
      "packages/tools/src/store.ts",
    ]);
  });
});

test("collectImportedFiles fails on a local import it cannot find, so no input is missed", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    await writeFile(join(root, "apps/api/src/rule.ts"), 'import "./gone.js";\n', "utf8");
    assert.throws(
      () =>
        collectImportedFiles(
          root,
          ["packages/evals/src/gate.ts"],
          fixtureSpec(root).workspacePackages,
        ),
      /cannot resolve "\.\/gone\.js" imported by apps\/api\/src\/rule\.ts/,
    );
  });
});

test("buildGateManifest is deterministic, sorted, and has no time in it", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const first = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
    const second = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
    assert.equal(first, second);
    const manifest = JSON.parse(first) as ReturnType<typeof buildGateManifest>;
    const paths = manifest.inputs.files.map((file) => file.path);
    assert.deepEqual(paths, [...paths].sort());
    assert.equal(manifest.inputs.count, 9);
    assert.equal(
      manifest.inputs.files.find((f) => f.path === "domains/demo/pack.json")?.kind,
      "data",
    );
    assert.equal(manifest.inputs.files.find((f) => f.path === "pnpm-lock.yaml")?.kind, "config");
    assert.equal(
      manifest.inputs.files.find((f) => f.path === "apps/api/src/rule.ts")?.kind,
      "code",
    );
    assert.deepEqual(manifest.settings, { minPassRate: 0.9 });
    assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  });
});

test("a Windows checkout (CRLF line endings) hashes the same as a Unix one", () => {
  assert.equal(hashText("a\r\nb\r\n"), hashText("a\nb\n"));
  assert.notEqual(hashText("a\nb\n"), hashText("a\nc\n"));
});

test("the check passes when nothing changed", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const committed = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
    assert.deepEqual(describeManifestDrift(committed, buildGateManifest(fixtureSpec(root))), []);
  });
});

test("the check catches a changed input: code, data or lockfile", async () => {
  for (const path of ["apps/api/src/rule.ts", "domains/demo/pack.json", "pnpm-lock.yaml"]) {
    await withTempDir("gate-manifest-", async (root) => {
      await writeFixture(root);
      const committed = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
      await writeFile(join(root, path), `${FIXTURE[path]}// changed\n`, "utf8");
      assert.deepEqual(describeManifestDrift(committed, buildGateManifest(fixtureSpec(root))), [
        `input changed: ${path}`,
      ]);
    });
  }
});

test("the check catches a newly imported file and one no longer imported", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const committed = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
    await writeFile(join(root, "apps/api/src/server.ts"), 'import "./unused.js";\n', "utf8");
    assert.deepEqual(describeManifestDrift(committed, buildGateManifest(fixtureSpec(root))), [
      "input changed: apps/api/src/server.ts",
      "new input not in the manifest: apps/api/src/unused.ts",
      "input no longer read by the gate: apps/api/src/rule.ts",
    ]);
  });
});

test("the check catches a changed setting and a hand-edited or broken manifest", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const committed = serialiseGateManifest(buildGateManifest(fixtureSpec(root)));
    const changedSetting = { ...fixtureSpec(root), details: { settings: { minPassRate: 0.8 } } };
    assert.deepEqual(describeManifestDrift(committed, buildGateManifest(changedSetting)), [
      "section changed: settings",
    ]);
    assert.deepEqual(
      describeManifestDrift(
        committed.replace(/\n {2}/g, "\n    "),
        buildGateManifest(fixtureSpec(root)),
      ),
      ["the manifest file's layout differs from what the generator writes"],
    );
    assert.deepEqual(describeManifestDrift("{", buildGateManifest(fixtureSpec(root))), [
      "the committed manifest is not valid JSON",
    ]);
  });
});

test("a pinned data file that is missing is an error, not a silent gap", async () => {
  await withTempDir("gate-manifest-", async (root) => {
    await writeFixture(root);
    const spec = {
      ...fixtureSpec(root),
      dataFiles: [{ path: "domains/demo/missing.json", reason: "gone" }],
    };
    assert.throws(
      () => buildGateManifest(spec),
      /pinned file not found: domains\/demo\/missing\.json/,
    );
  });
});
