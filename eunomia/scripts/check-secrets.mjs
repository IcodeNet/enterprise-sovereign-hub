#!/usr/bin/env node
/**
 * Secret scan for E10 (production deployment and DevSecOps).
 *
 * Words used here:
 *   secret scan  a search of the files for text that looks like a password,
 *                key or token committed by mistake (for example a database
 *                address with its password in it).
 *   finding      one place (a file and a line) where the scanner found such
 *                text, with its kind, e.g. "PostgreSQLConnection" (a
 *                PostgreSQL connection string with a password).
 *   secretlint   the scanner used (an npm package, pinned in the lockfile),
 *                with its recommended rules (.secretlintrc.json in eunomia/).
 *
 * What it does: lists every file git tracks in the repository
 * (`git ls-files`, the whole repository, not only eunomia/), runs secretlint
 * over them and fails on any finding that scripts/secret-scan-ignore.json
 * does not list. secretlint leaves out some files by name (under a
 * node_modules folder, or named .secretlintrc* or .secretlintignore*); the
 * script passes each of those on standard input so it is scanned too, and
 * stops if any tracked file is still not read. Binary files (pictures, fonts)
 * are read but not scanned by secretlint; the script reports how many.
 * secretlint hides the found values in its report, and this
 * script prints only the file, the line and the kind, never the text found.
 *
 * The ignore list (scripts/secret-scan-ignore.json) is a reviewed list of
 * findings that are not secrets (throwaway values used only in CI, local
 * development or tests). secretlint's own ways to skip things (a
 * .secretlintignore file, or an "allows" pattern in its config) skip a whole
 * file or a value everywhere and never say when they stop matching, so this
 * list is kept here instead. Each entry names one exact place, with five
 * fields, all required:
 *   file      the file's path from the repository root, with "/" separators
 *   line      the line number of the finding (1 is the first line)
 *   kind      the kind secretlint reports there (its message id)
 *   reason    why the value there is safe
 *   reviewBy  a date, YYYY-MM-DD: the entry is honoured up to and including
 *             that day (UTC) and fails the check from the next day
 * An entry also fails the check when no finding matches it (unused: the line
 * moved, or the value is gone), and when its review-by date is more than
 * MAX_REVIEW_DAYS (180) days after the run date. A tracked .secretlintignore
 * file fails the check too, so this list stays the only way to skip one.
 *
 * Usage (from eunomia/):
 *   node scripts/check-secrets.mjs            scan the repository and check it
 *   --root <dir>         another git repository to scan (default: the one
 *                        this script is in; used by the script's own test)
 *   --ignore-list <file> another ignore list (default:
 *                        scripts/secret-scan-ignore.json)
 *   --today <YYYY-MM-DD> the day used for review-by dates (default: today, UTC;
 *                        used by the test)
 *   --secretlint <file>  another secretlint program to run (default: the one
 *                        installed in eunomia/; used by the test to stand in
 *                        a scanner that fails)
 *   Each option also takes the form --name=value.
 *
 * Exit codes:
 *   0  no finding outside the ignore list, and every entry in date and used
 *   1  a rule broken: a finding not on the list, an expired, unused or
 *      too-far entry, or a tracked .secretlintignore file
 *   2  a usage error: an unknown argument, a missing value, or an ignore
 *      list that is missing or malformed
 *   3  the scan could not be run or read (git or secretlint failed, or its
 *      report is not what was expected). This fails the check on purpose: a
 *      pass must mean "scanned and clean", never "not scanned".
 *
 * Not covered: the git history (a secret committed and later removed). See
 * the doc below for the one-off history scan with gitleaks.
 *
 * CI runs it as "Secret scan" in .github/workflows/eunomia-pr.yml.
 * The plan it serves: docs/industrialisation/18-e10-deployment-inventory.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EUNOMIA = join(HERE, "..");
const DEFAULT_IGNORE_LIST = join(HERE, "secret-scan-ignore.json");
const CONFIG = join(EUNOMIA, ".secretlintrc.json");
const DOC = "eunomia/docs/industrialisation/18-e10-deployment-inventory.md";

/**
 * The furthest ahead a review-by date may be, in days after the run date.
 * The listed values are throwaway ones that rarely change, so twice a year
 * is often enough to confirm each is still only a test or development value,
 * and short enough that a stale entry cannot stay for ever.
 */
const MAX_REVIEW_DAYS = 180;
/**
 * Files passed to secretlint per run. About 1,200 files are tracked; batches
 * keep each command line well under the operating system's length limit.
 */
const FILES_PER_BATCH = 300;
/** The largest report secretlint may print, in bytes (64 MiB). */
const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const ENTRY_FIELDS = ["file", "line", "kind", "reason", "reviewBy"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function usageError(message) {
  console.error(`check-secrets: ${message}`);
  process.exit(2);
}

function scanUnavailable(message) {
  console.error(`check-secrets: the secret scan could not be run: ${message}`);
  console.error("  This step fails rather than pass without a scan.");
  process.exit(3);
}

// Arguments.
const options = {
  root: undefined,
  "ignore-list": DEFAULT_IGNORE_LIST,
  today: undefined,
  secretlint: undefined,
};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const match = /^--(root|ignore-list|today|secretlint)(?:=(.*))?$/.exec(arg);
  if (!match)
    usageError(`unknown argument: ${arg} (expected --root, --ignore-list, --today, --secretlint)`);
  const value = match[2] ?? args[++i];
  if (!value) usageError(`--${match[1]} needs a value`);
  options[match[1]] = value;
}

function isRealDate(text) {
  if (!DATE_PATTERN.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

const today = options.today ?? new Date().toISOString().slice(0, 10);
if (!isRealDate(today)) usageError(`--today must be a date as YYYY-MM-DD, got ${today}`);

// The ignore list.
function readIgnoreList(path) {
  if (!existsSync(path)) usageError(`ignore list not found: ${path}`);
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    usageError(`ignore list is not valid JSON: ${path} (${error.message})`);
  }
  if (!data || !Array.isArray(data.ignored)) {
    usageError(`ignore list must be an object with an "ignored" list: ${path}`);
  }
  const seen = new Set();
  data.ignored.forEach((entry, index) => {
    const where = `ignore list entry ${index + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      usageError(`${where} must be an object with ${ENTRY_FIELDS.join(", ")}`);
    }
    for (const field of ENTRY_FIELDS.filter((f) => f !== "line")) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        usageError(`${where} needs a non-empty "${field}"`);
      }
    }
    if (!Number.isInteger(entry.line) || entry.line < 1) {
      usageError(`${where}: "line" must be a whole number, 1 or more`);
    }
    const unknown = Object.keys(entry).filter((key) => !ENTRY_FIELDS.includes(key));
    if (unknown.length) usageError(`${where} has unknown fields: ${unknown.join(", ")}`);
    if (entry.file.includes("\\") || entry.file.startsWith("/")) {
      usageError(`${where}: "file" must be a path from the repository root with "/" separators`);
    }
    if (!isRealDate(entry.reviewBy)) {
      usageError(`${where}: "reviewBy" must be a date as YYYY-MM-DD, got ${entry.reviewBy}`);
    }
    const key = placeKey(entry);
    if (seen.has(key)) usageError(`${where} repeats ${describe(entry)}`);
    seen.add(key);
  });
  return data.ignored;
}

function placeKey(place) {
  return `${place.file}:${place.line} ${place.kind}`;
}

function describe(place) {
  return `${place.kind} at ${place.file}:${place.line}`;
}

const ignoreList = readIgnoreList(options["ignore-list"]);

// The files to scan.
function git(root, gitArgs) {
  const run = spawnSync("git", ["-C", root, ...gitArgs], {
    encoding: "utf8",
    maxBuffer: MAX_REPORT_BYTES,
  });
  if (run.error) scanUnavailable(`could not start git (${run.error.message})`);
  if (run.status !== 0) scanUnavailable(`git ${gitArgs[0]} failed: ${run.stderr.trim()}`);
  return run.stdout;
}

const root = options.root ?? git(EUNOMIA, ["rev-parse", "--show-toplevel"]).trim();
const tracked = git(root, ["ls-files", "-z"]).split("\0").filter(Boolean);
// A file deleted from the working tree but not yet from git cannot be read;
// only regular files are scanned (not links or submodule folders).
const files = tracked.filter((file) => {
  const path = join(root, file);
  return existsSync(path) && statSync(path).isFile();
});
if (files.length === 0) scanUnavailable(`git lists no files to scan in ${root}`);

// The scan.
function secretlintBin() {
  if (options.secretlint) {
    if (!existsSync(options.secretlint)) {
      scanUnavailable(`could not start secretlint: ${options.secretlint} does not exist`);
    }
    return options.secretlint;
  }
  try {
    const require = createRequire(join(EUNOMIA, "package.json"));
    const pkgPath = require.resolve("secretlint/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.secretlint;
    return join(dirname(pkgPath), bin);
  } catch (error) {
    scanUnavailable(`secretlint is not installed (run pnpm install in eunomia/): ${error.message}`);
  }
}

const bin = secretlintBin();
const BASE_ARGS = ["--format", "json", "--no-color", "--secretlintrc", CONFIG];

/** Runs secretlint once and returns its report: one result per file it read. */
function runSecretlint(extraArgs, input) {
  const run = spawnSync(process.execPath, [bin, ...BASE_ARGS, ...extraArgs], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAX_REPORT_BYTES,
    input,
  });
  if (run.error) scanUnavailable(`could not start secretlint (${run.error.message})`);
  // secretlint exits 0 when it finds nothing and 1 when it finds something;
  // anything else is its own failure.
  if (run.status !== 0 && run.status !== 1) {
    scanUnavailable(`secretlint exited ${run.status}: ${run.stderr.trim()}`);
  }
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    scanUnavailable(`secretlint's report is not JSON (exit ${run.status}): ${run.stderr.trim()}`);
  }
  if (!Array.isArray(report)) scanUnavailable("secretlint's report is not a list of files");
  // A secretlint run that finds something must report it; exit 1 with an
  // empty report would mean the report was lost.
  if (run.status === 1 && !report.some((r) => (r?.messages ?? []).length)) {
    scanUnavailable("secretlint exited 1 but reported no finding");
  }
  return report;
}

const findings = [];
/** Repository paths of the files secretlint reported on, as text or binary. */
const reported = new Map();
function collect(report) {
  for (const result of report) {
    if (typeof result?.filePath !== "string") scanUnavailable("a report entry has no file path");
    const file = relative(root, resolve(root, result.filePath)).split(sep).join("/");
    reported.set(file, result.sourceContentType === "binary" ? "binary" : "text");
    for (const message of result.messages ?? []) {
      const line = message?.loc?.start?.line;
      if (!Number.isInteger(line) || typeof message.messageId !== "string") {
        scanUnavailable(`a finding in ${file} has no line or kind`);
      }
      findings.push({ file, line, kind: message.messageId, rule: message.ruleId ?? "" });
    }
  }
}

for (let start = 0; start < files.length; start += FILES_PER_BATCH) {
  const batch = files.slice(start, start + FILES_PER_BATCH);
  // --no-glob: names such as app/[id]/page.tsx are file names, not patterns.
  // --no-gitignore: a tracked file is scanned even when a .gitignore rule
  // matches it. Found values stay masked (secretlint's default).
  collect(runSecretlint(["--no-glob", "--no-gitignore", ...batch]));
}

// secretlint quietly leaves out some files it is given: anything under a
// node_modules folder, and files named .secretlintrc* or .secretlintignore*
// (its own config, so also eunomia/.secretlintrc.json). Each such tracked
// file is scanned again by passing its text on standard input under its own
// name, which secretlint does not leave out. A file still missing after that
// stops the check (exit 3): every tracked file must be read.
const skipped = files.filter((file) => !reported.has(file));
for (const file of skipped) {
  collect(runSecretlint(["--stdinFileName", file], readFileSync(join(root, file))));
}
const stillMissing = files.filter((file) => !reported.has(file));
if (stillMissing.length) {
  scanUnavailable(
    `secretlint did not read ${stillMissing.length} tracked files, even on standard input: ${stillMissing.slice(0, 5).join(", ")}`,
  );
}
const binaryCount = [...reported.values()].filter((type) => type === "binary").length;

const ignoredKeys = new Map(ignoreList.map((entry, index) => [placeKey(entry), index]));
const used = new Set();
const unlisted = [];
for (const finding of findings) {
  const index = ignoredKeys.get(placeKey(finding));
  if (index === undefined) unlisted.push(finding);
  else used.add(index);
}
const unused = ignoreList.filter((_, index) => !used.has(index));
const expired = ignoreList.filter((entry) => entry.reviewBy < today);
const latestReviewBy = new Date(Date.parse(`${today}T00:00:00Z`) + MAX_REVIEW_DAYS * 86_400_000)
  .toISOString()
  .slice(0, 10);
const tooFar = ignoreList.filter((entry) => entry.reviewBy > latestReviewBy);
const ignoreFiles = tracked.filter((file) => file.split("/").pop() === ".secretlintignore");

const problems = [];
for (const finding of unlisted) {
  problems.push(
    `possible secret not on the ignore list: ${describe(finding)} (rule ${finding.rule}). The value is not shown here; open the file at that line.`,
  );
}
for (const entry of unused) {
  const moved = unlisted.find((f) => f.file === entry.file && f.kind === entry.kind);
  const hint = moved
    ? ` A ${entry.kind} finding is now at line ${moved.line} of the same file: if it is the same value, update "line".`
    : " Delete it.";
  problems.push(`ignore list entry no longer matches a finding: ${describe(entry)}.${hint}`);
}
for (const entry of tooFar) {
  problems.push(
    `ignore list entry's review-by date (${entry.reviewBy}) is more than ${MAX_REVIEW_DAYS} days ahead (latest allowed: ${latestReviewBy}): ${describe(entry)}. Set an earlier date.`,
  );
}
for (const entry of expired) {
  problems.push(
    `ignore list entry past its review-by date (${entry.reviewBy}): ${describe(entry)}. Check the value is still only a test or development value, then set a new date.`,
  );
}
for (const file of ignoreFiles) {
  problems.push(
    `${file}: a .secretlintignore file skips whole files without review. Delete it and list each finding in scripts/secret-scan-ignore.json instead.`,
  );
}

if (problems.length) {
  for (const problem of problems) console.error(problem);
  console.error(
    `\nIf a real secret was committed: remove it, and treat it as leaked (change it where it is used; removing it from the files does not remove it from git history). If the value is a throwaway one used only in CI, local development or tests, add an entry to eunomia/scripts/secret-scan-ignore.json with the file, line, kind, reason and a review-by date. See ${DOC}.`,
  );
  process.exit(1);
}

console.log(
  `secret scan ok: ${files.length} tracked files read (${files.length - binaryCount} as text and scanned, ${binaryCount} binary, which secretlint does not scan; ${skipped.length} passed on standard input because secretlint leaves them out by name), ${findings.length} findings, all on the ignore list (${ignoreList.length} entries, all in date and used).`,
);
process.exit(0);
