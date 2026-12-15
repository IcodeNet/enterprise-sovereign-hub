/**
 * The Node.js and pnpm versions this project builds and tests with are
 * written in one place each, and everything else agrees with them (E12,
 * item 4 of section 4 in docs/industrialisation/22-e12-packaging-inventory.md).
 *
 * - eunomia/.nvmrc holds the Node.js major version (the file a Node.js
 *   version manager such as nvm or fnm reads).
 * - The workspace root's package.json pins the exact pnpm in `packageManager`
 *   (corepack installs that one).
 * Checked against them:
 * - `engines` in the root package.json (the field that states which Node.js
 *   and pnpm versions a package runs on) names the same majors;
 * - both Dockerfiles start from a node image of that major;
 * - every CI job that sets up pnpm (with `corepack enable`) takes its Node.js
 *   version from eunomia/.nvmrc (`node-version-file`), never a fixed number,
 *   so a change to .nvmrc changes CI too.
 * This records what the project is tested on, not the versions it promises to
 * customers (item 11, an owner decision).
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const WORKSPACE = new URL("..", import.meta.url);
const WORKFLOWS = new URL("../.github/workflows/", WORKSPACE);

function read(url) {
  return readFileSync(url, "utf8");
}

/** The major version in .nvmrc: one whole number, nothing else. */
export function nvmrcMajor(text) {
  const match = /^\s*(\d+)\s*$/.exec(text);
  if (!match)
    throw new Error(
      `.nvmrc must hold one Node.js major version, such as 22; found ${JSON.stringify(text)}`,
    );
  return Number(match[1]);
}

/**
 * A workflow's jobs as { name, text } pairs: the text under `jobs:` split at
 * each job's name (two spaces in). Enough for these files; not a YAML parser.
 */
export function jobs(workflow) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (start === -1) return [];
  const result = [];
  for (const line of lines.slice(start + 1)) {
    const name = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (name) result.push({ name: name[1], text: "" });
    else if (/^\S/.test(line)) break;
    else if (result.length > 0) result.at(-1).text += `${line}\n`;
  }
  return result;
}

/** Problems with how one job sets up Node.js, if it sets up pnpm. */
export function jobProblems(job) {
  if (!/corepack enable/.test(job.text)) return [];
  const problems = [];
  if (!/actions\/setup-node@/.test(job.text)) problems.push("sets up pnpm but not Node.js");
  if (/^\s*node-version:/m.test(job.text)) problems.push("gives a fixed node-version");
  if (!/^\s*node-version-file:\s*eunomia\/\.nvmrc\s*$/m.test(job.text)) {
    problems.push("does not read node-version-file: eunomia/.nvmrc");
  }
  return problems;
}

const major = nvmrcMajor(read(new URL(".nvmrc", WORKSPACE)));
const manifest = JSON.parse(read(new URL("package.json", WORKSPACE)));

test("nvmrcMajor reads a bare major version and refuses anything else", () => {
  assert.equal(nvmrcMajor("22\n"), 22);
  assert.throws(() => nvmrcMajor("v22\n"));
  assert.throws(() => nvmrcMajor("22.1.0\n"));
  assert.throws(() => nvmrcMajor("lts/*\n"));
});

test("jobProblems accepts .nvmrc and refuses a fixed version", () => {
  const good =
    "    steps:\n      - uses: actions/setup-node@x\n        with:\n          node-version-file: eunomia/.nvmrc\n      - run: corepack enable\n";
  assert.deepEqual(jobProblems({ name: "a", text: good }), []);
  const fixed = good.replace("node-version-file: eunomia/.nvmrc", "node-version: 22");
  assert.deepEqual(jobProblems({ name: "a", text: fixed }), [
    "gives a fixed node-version",
    "does not read node-version-file: eunomia/.nvmrc",
  ]);
  assert.deepEqual(
    jobProblems({ name: "npm", text: "      - run: npm ci\n" }),
    [],
    "a job without pnpm is not checked",
  );
});

test("engines in the root package.json match .nvmrc and packageManager", () => {
  assert.equal(
    manifest.engines?.node,
    `${major}.x`,
    "engines.node must be the .nvmrc major, such as 22.x",
  );
  const pinned = /^pnpm@(\d+)\.\d+\.\d+$/.exec(manifest.packageManager ?? "");
  assert.ok(
    pinned,
    `packageManager must pin an exact pnpm, such as pnpm@11.13.1; found ${manifest.packageManager}`,
  );
  assert.equal(
    manifest.engines?.pnpm,
    `${pinned[1]}.x`,
    "engines.pnpm must be the major of the pnpm in packageManager",
  );
});

test("both Dockerfiles start from the .nvmrc major", () => {
  for (const app of ["api", "web"]) {
    const from = read(new URL(`apps/${app}/Dockerfile`, WORKSPACE))
      .split(/\r?\n/)
      .filter((line) => /^FROM\s/i.test(line));
    assert.ok(from.length > 0, `apps/${app}/Dockerfile has no FROM line`);
    for (const line of from) {
      assert.match(
        line,
        new RegExp(`^FROM\\s+node:${major}-`, "i"),
        `apps/${app}/Dockerfile: ${line}`,
      );
    }
  }
});

test("every CI job that sets up pnpm takes Node.js from eunomia/.nvmrc", () => {
  const problems = [];
  let checked = 0;
  for (const file of readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name))) {
    for (const job of jobs(read(new URL(file, WORKFLOWS)))) {
      if (/corepack enable/.test(job.text)) checked += 1;
      for (const problem of jobProblems(job)) problems.push(`${file}, job ${job.name}: ${problem}`);
    }
  }
  assert.ok(checked > 0, "found no CI job that sets up pnpm; has the workflow layout changed?");
  assert.deepEqual(problems, []);
});
