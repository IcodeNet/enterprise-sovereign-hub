/**
 * Tests for scripts/check-secrets.mjs, the E10 secret scan that CI runs on
 * every pull request. Most tests make a small git repository in a temporary
 * folder, add files to it (git add only, no commit) and run the script on it
 * with --root, a temporary --ignore-list and a fixed --today, so the real
 * ignore list is never read or changed. The last test scans the real
 * repository with the real ignore list.
 *
 * The fake secret is built at run time by joining pieces, so this file holds
 * no text a secret scanner would flag. It points at no real database.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-secrets.mjs", import.meta.url));
const TODAY = "2026-12-14";
const KIND = "PostgreSQLConnection";
/** The made-up password, kept apart so a test can check it is never printed. */
const FAKE_PASSWORD = ["not", "a", "real", "pass"].join("-");
/** A PostgreSQL connection string with a password, joined at run time. */
const FAKE_SECRET = ["postg", "res://", "scan-user:", FAKE_PASSWORD, "@db.example/app"].join("");

/**
 * Makes a git repository with the given files (path to text), adds them,
 * runs the script on it and removes the folder. `ignored` is the ignore
 * list's entries; `listText` replaces the ignore list file's text.
 */
function scan(
  files,
  ignored = [],
  { listText, extraArgs = [], gitInit = true, forceAdd = [], fakeSecretlint } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "secrets-"));
  const repo = join(dir, "repo");
  const list = join(dir, "ignore.json");
  try {
    mkdirSync(repo);
    if (gitInit) spawnSync("git", ["init", "-q", repo]);
    for (const [path, text] of Object.entries(files)) {
      const full = join(repo, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
    if (gitInit) spawnSync("git", ["-C", repo, "add", "-A"]);
    // git add -f adds a file even though a .gitignore rule matches it.
    for (const path of forceAdd) spawnSync("git", ["-C", repo, "add", "-f", path]);
    writeFileSync(list, listText ?? JSON.stringify({ ignored }));
    // A stand-in scanner: a small Node program whose text the test gives.
    const fake = [];
    if (fakeSecretlint !== undefined) {
      const fakePath = join(dir, "fake-secretlint.mjs");
      writeFileSync(fakePath, fakeSecretlint);
      fake.push("--secretlint", fakePath);
    }
    return spawnSync(
      process.execPath,
      [SCRIPT, "--root", repo, "--ignore-list", list, "--today", TODAY, ...fake, ...extraArgs],
      // Stops git looking above the temporary folder for a repository.
      { encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: dir } },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CLEAN = { "README.md": "Nothing to see here.\n" };
/** The fake secret on line 3 of config/app.env. */
const LEAKY = {
  ...CLEAN,
  "config/app.env": `# example\nNAME=demo\nDATABASE_URL=${FAKE_SECRET}\n`,
};
const entry = (overrides = {}) => ({
  file: "config/app.env",
  line: 3,
  kind: KIND,
  reason: "Test: a made-up value used only by this test.",
  reviewBy: "2027-01-31",
  ...overrides,
});

test("a clean repository passes", () => {
  const run = scan(CLEAN);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /secret scan ok: 1 tracked files/);
});

test("a fake secret in a tracked file fails, naming the place but not the value", () => {
  const run = scan(LEAKY);
  assert.equal(run.status, 1, run.stderr);
  assert.match(
    run.stderr,
    /possible secret not on the ignore list: PostgreSQLConnection at config\/app\.env:3/,
  );
  assert.ok(!run.stderr.includes(FAKE_PASSWORD), "the found value was printed");
  assert.ok(!run.stdout.includes(FAKE_PASSWORD), "the found value was printed");
});

test("a tracked file is scanned even when a .gitignore rule matches it", () => {
  const withIgnore = { ...LEAKY, ".gitignore": "config/\n" };
  assert.equal(scan(withIgnore).status, 0, "an untracked, ignored file is not scanned");
  const run = scan(withIgnore, [], { forceAdd: ["config/app.env"] });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /PostgreSQLConnection at config\/app\.env:3/);
});

test("a tracked file a .gitignore rule matches is scanned directly, not on standard input", () => {
  const run = scan({ ...CLEAN, ".gitignore": "config/\n", "config/app.env": "NAME=demo\n" }, [], {
    forceAdd: ["config/app.env"],
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /3 tracked files read \(3 as text and scanned, 0 binary.*; 0 passed on standard input/,
  );
});

test("a finding on the ignore list passes", () => {
  const run = scan(LEAKY, [entry()]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 findings, all on the ignore list \(1 entries/);
});

test("an entry on its review-by day passes; the day after it fails", () => {
  assert.equal(scan(LEAKY, [entry({ reviewBy: TODAY })]).status, 0);
  const run = scan(LEAKY, [entry({ reviewBy: "2026-12-13" })]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /past its review-by date \(2026-12-13\)/);
});

test("a review-by date 180 days ahead passes and 181 days ahead fails", () => {
  assert.equal(scan(LEAKY, [entry({ reviewBy: "2027-06-12" })]).status, 0);
  const run = scan(LEAKY, [entry({ reviewBy: "2027-06-13" })]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /more than 180 days ahead \(latest allowed: 2027-06-12\)/);
});

test("an unused ignore entry fails", () => {
  const run = scan(CLEAN, [entry()]);
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /no longer matches a finding: PostgreSQLConnection at config\/app\.env:3\. Delete it\./,
  );
});

test("an entry for another line does not cover a finding, and the message says it moved", () => {
  const run = scan(LEAKY, [entry({ line: 2 })]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not on the ignore list: PostgreSQLConnection at config\/app\.env:3/);
  assert.match(run.stderr, /now at line 3 of the same file/);
});

test("an entry for another file or another kind does not cover a finding", () => {
  assert.equal(scan(LEAKY, [entry({ file: "config/other.env" })]).status, 1);
  assert.equal(scan(LEAKY, [entry({ kind: "AWSAccessKeyID" })]).status, 1);
});

test("a tracked .secretlintignore file fails", () => {
  const run = scan({ ...CLEAN, ".secretlintignore": "config/\n" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /\.secretlintignore: a \.secretlintignore file skips whole files/);
});

test("a malformed ignore list is a usage error (exit 2)", () => {
  const cases = [
    { listText: "not json" },
    { listText: JSON.stringify({ accepted: [] }) },
    { ignored: [entry({ reason: "" })] },
    { ignored: [entry({ line: "3" })] },
    { ignored: [entry({ line: 0 })] },
    { ignored: [{ ...entry(), extra: "x" }] },
    { ignored: [entry({ reviewBy: "2027-02-30" })] },
    { ignored: [entry({ file: "/config/app.env" })] },
    { ignored: [entry(), entry({ reason: "Another reason." })] },
  ];
  for (const { listText, ignored = [] } of cases) {
    const run = scan(LEAKY, ignored, { listText });
    assert.equal(run.status, 2, `expected exit 2 for ${listText ?? JSON.stringify(ignored)}`);
  }
  assert.match(scan(LEAKY, [], { listText: "not json" }).stderr, /ignore list is not valid JSON/);
});

test("an unknown argument is a usage error (exit 2)", () => {
  assert.equal(scan(CLEAN, [], { extraArgs: ["--files", "x"] }).status, 2);
});

test("a folder that is not a git repository cannot be scanned (exit 3)", () => {
  const run = scan(CLEAN, [], { gitInit: false });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /the secret scan could not be run/);
});

test("files secretlint leaves out by name are still scanned", () => {
  // Under node_modules, and named like secretlint's own config or ignore file.
  for (const path of [
    "node_modules/pkg/app.env",
    ".secretlintignore.bak",
    "config/.secretlintrc.json",
  ]) {
    const run = scan({ ...CLEAN, [path]: `a\nb\nDATABASE_URL=${FAKE_SECRET}\n` });
    assert.equal(run.status, 1, `${path}: ${run.stderr}`);
    assert.match(
      run.stderr,
      new RegExp(`PostgreSQLConnection at ${path.replaceAll(".", "\\.")}:3`),
    );
    assert.ok(!run.stderr.includes(FAKE_PASSWORD), "the found value was printed");
  }
  const run = scan({ ...CLEAN, "node_modules/pkg/index.js": "export {};\n" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /2 tracked files read \(2 as text and scanned, 0 binary.*1 passed on standard input/,
  );
});

test("binary files are counted as read but not scanned", () => {
  const run = scan({ ...CLEAN, "logo.bin": Buffer.from([0, 1, 2, 3, 255, 0, 7]) });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /2 tracked files read \(1 as text and scanned, 1 binary/);
});

test("a repository with no tracked files cannot be scanned (exit 3)", () => {
  const run = scan({});
  assert.equal(run.status, 3);
  assert.match(run.stderr, /git lists no files to scan/);
});

test("a secretlint that cannot be started stops the check (exit 3)", () => {
  const run = scan(CLEAN, [], { extraArgs: ["--secretlint", "/no/such/secretlint.js"] });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /could not start secretlint/);
});

test("a secretlint that fails on its own stops the check (exit 3)", () => {
  const run = scan(CLEAN, [], { fakeSecretlint: 'console.error("boom"); process.exit(2);\n' });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /secretlint exited 2: boom/);
});

test("a report that is not JSON stops the check (exit 3)", () => {
  const run = scan(CLEAN, [], { fakeSecretlint: 'console.log("not json");\n' });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /report is not JSON/);
});

test("a run that exits 1 with an empty report stops the check (exit 3)", () => {
  const run = scan(CLEAN, [], { fakeSecretlint: 'console.log("[]"); process.exit(1);\n' });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /exited 1 but reported no finding/);
});

test("a finding with no line stops the check (exit 3)", () => {
  const report = JSON.stringify([
    { filePath: "README.md", messages: [{ messageId: KIND, ruleId: "x" }] },
  ]);
  const run = scan(CLEAN, [], {
    fakeSecretlint: `console.log(${JSON.stringify(report)}); process.exit(1);\n`,
  });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /a finding in README\.md has no line or kind/);
});

test("a tracked file the scanner never reports stops the check (exit 3)", () => {
  const run = scan(CLEAN, [], { fakeSecretlint: 'console.log("[]");\n' });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /did not read 1 tracked files, even on standard input: README\.md/);
});

test("an option with no value is a usage error (exit 2)", () => {
  const run = scan(CLEAN, [], { extraArgs: ["--ignore-list"] });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--ignore-list needs a value/);
});

test("a --today that is not a real date is a usage error (exit 2)", () => {
  const run = scan(CLEAN, [], { extraArgs: ["--today", "2026-13-01"] });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /--today must be a date as YYYY-MM-DD, got 2026-13-01/);
});

test("the real repository passes with the real ignore list", () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /secret scan ok/);
});
