#!/usr/bin/env node
/**
 * Dependency audit check for E10 (production deployment and DevSecOps).
 *
 * Words used here:
 *   advisory  a published record of a known weakness in some versions of a
 *             package, with an id such as GHSA-xxxx-xxxx-xxxx (GHSA: GitHub
 *             Security Advisory, the id GitHub's advisory database gives it)
 *             and a severity: info, low, moderate, high or critical.
 *   finding   an advisory that matches a package version this workspace
 *             installs.
 *
 * What it does: runs `pnpm audit --prod --audit-level high --json` (the
 * packages the apps run with, not development tools), which asks the npm
 * registry's audit service which installed versions have advisories. Any high
 * or critical finding fails the check unless scripts/audit-allowlist.json
 * accepts it. Low and moderate findings never fail it.
 *
 * The allowlist (scripts/audit-allowlist.json) is a reviewed list of accepted
 * findings. Each entry has four fields, all required:
 *   advisory  the advisory's GHSA id, e.g. "GHSA-abcd-1234-wxyz"
 *   package   the npm package it is reported against, e.g. "postcss"
 *   reason    why it is accepted for now (for example: the weak code is never
 *             reached, and the fix waits for a parent package's release)
 *   reviewBy  a date, YYYY-MM-DD: the entry is honoured up to and including
 *             that day (UTC) and fails the check from the next day
 * An entry also fails the check when nothing in today's audit matches it
 * (unused), so the list can only hold findings that still exist, and when its
 * review-by date is more than MAX_REVIEW_DAYS (90) days after the run date.
 *
 * pnpm has an ignore list of its own (auditConfig.ignoreGhsas in
 * pnpm-workspace.yaml) that drops advisories with no reason or date. The
 * check fails if anything was dropped that way (see "Hidden advisories"
 * below), so the allowlist here is the only way to accept a finding.
 *
 * Usage (from eunomia/):
 *   node scripts/check-audit.mjs                   run pnpm audit and check it
 *   --input <file>       read a saved `pnpm audit --json` report instead of
 *                        running pnpm (used by the script's own test)
 *   --allowlist <file>   another allowlist file (default:
 *                        scripts/audit-allowlist.json)
 *   --today <YYYY-MM-DD> the day used for review-by dates (default: today, UTC;
 *                        used by the test)
 *   Each option also takes the form --name=value.
 *
 * Exit codes:
 *   0  no unaccepted high or critical finding, and every allowlist entry is
 *      in date and used
 *   1  a rule broken: an unaccepted finding, an expired, unused or too-far
 *      entry, or high or critical advisories hidden by pnpm's ignore list
 *   2  a usage error: an unknown argument, a missing value, or an allowlist
 *      file that is missing or malformed
 *   3  the audit could not be run or read, e.g. the registry's audit service
 *      is down, the report is not JSON, or an advisory has a missing or
 *      unknown severity. This fails the check on purpose instead of passing quietly:
 *      a pass must mean "audited and clean", never "not audited". Re-run the
 *      job later; if the service stays down, say so in the pull request.
 *
 * CI runs it as "Dependency audit" in .github/workflows/eunomia-pr.yml.
 * The plan it serves: docs/industrialisation/18-e10-deployment-inventory.md.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ALLOWLIST = join(HERE, "audit-allowlist.json");
const DOC = "docs/industrialisation/18-e10-deployment-inventory.md";

/** Severities that fail the check, as pnpm names them. */
const FAILING_SEVERITIES = new Set(["high", "critical"]);
/** Every severity pnpm writes, exactly as it writes them (lower case). */
const KNOWN_SEVERITIES = new Set(["info", "low", "moderate", "high", "critical"]);
/**
 * The furthest ahead a review-by date may be, in days after the run date.
 * Ninety days (about one quarter) keeps each accepted finding in front of a
 * reviewer a few times a year: long enough for a parent package to ship its
 * fix, short enough that an "accept for now" cannot quietly become forever.
 */
const MAX_REVIEW_DAYS = 90;
const ENTRY_FIELDS = ["advisory", "package", "reason", "reviewBy"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function usageError(message) {
  console.error(`check-audit: ${message}`);
  process.exit(2);
}

function auditUnavailable(message) {
  console.error(`check-audit: the dependency audit could not be run: ${message}`);
  console.error(
    "  This step fails rather than pass without an audit. If the npm registry's audit service is down, re-run the job later.",
  );
  process.exit(3);
}

// Arguments.
const options = { input: undefined, allowlist: DEFAULT_ALLOWLIST, today: undefined };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const match = /^--(input|allowlist|today)(?:=(.*))?$/.exec(arg);
  if (!match) usageError(`unknown argument: ${arg} (expected --input, --allowlist, --today)`);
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

/** GHSA ids compare without regard to case. */
function normaliseId(id) {
  return String(id).trim().toUpperCase();
}

// The allowlist.
function readAllowlist(path) {
  if (!existsSync(path)) usageError(`allowlist not found: ${path}`);
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    usageError(`allowlist is not valid JSON: ${path} (${error.message})`);
  }
  if (!data || !Array.isArray(data.accepted)) {
    usageError(`allowlist must be an object with an "accepted" list: ${path}`);
  }
  const seen = new Set();
  data.accepted.forEach((entry, index) => {
    const where = `allowlist entry ${index + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      usageError(`${where} must be an object with ${ENTRY_FIELDS.join(", ")}`);
    }
    for (const field of ENTRY_FIELDS) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        usageError(`${where} needs a non-empty "${field}"`);
      }
    }
    const unknown = Object.keys(entry).filter((key) => !ENTRY_FIELDS.includes(key));
    if (unknown.length) usageError(`${where} has unknown fields: ${unknown.join(", ")}`);
    if (!/^GHSA-/i.test(entry.advisory)) {
      usageError(`${where}: "advisory" must be a GHSA id, e.g. GHSA-abcd-1234-wxyz`);
    }
    if (!isRealDate(entry.reviewBy)) {
      usageError(`${where}: "reviewBy" must be a date as YYYY-MM-DD, got ${entry.reviewBy}`);
    }
    const key = `${normaliseId(entry.advisory)} ${entry.package}`;
    if (seen.has(key)) usageError(`${where} repeats ${entry.advisory} for ${entry.package}`);
    seen.add(key);
  });
  return data.accepted;
}

// The audit report.
function readReport() {
  let text;
  if (options.input) {
    if (!existsSync(options.input)) usageError(`--input file not found: ${options.input}`);
    text = readFileSync(options.input, "utf8");
  } else {
    // pnpm exits 1 when it lists any advisory, so its exit code alone says
    // nothing: the JSON it prints is what is read.
    const run = spawnSync("pnpm", ["audit", "--prod", "--audit-level", "high", "--json"], {
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (run.error) auditUnavailable(`could not start pnpm (${run.error.message})`);
    text = run.stdout;
    if (!text.trim())
      auditUnavailable(`pnpm printed nothing (exit ${run.status}): ${run.stderr.trim()}`);
  }
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    auditUnavailable("the report is not JSON");
  }
  if (report && report.error) {
    const detail = report.error.message ?? JSON.stringify(report.error);
    auditUnavailable(`pnpm reported an error: ${detail}`);
  }
  if (!report || typeof report.advisories !== "object" || report.advisories === null) {
    auditUnavailable('the report has no "advisories" object');
  }
  const counts = report.metadata?.vulnerabilities;
  if (!counts || [...FAILING_SEVERITIES].some((s) => !Number.isInteger(counts[s]))) {
    auditUnavailable('the report has no "metadata.vulnerabilities" counts for high and critical');
  }
  // A severity this script does not know would otherwise be skipped as "not
  // high", so an odd report could pass. Refuse to read it instead.
  for (const [key, advisory] of Object.entries(report.advisories)) {
    if (!KNOWN_SEVERITIES.has(advisory?.severity)) {
      auditUnavailable(
        `advisory ${advisory?.github_advisory_id || key} has a missing or unknown severity: ${JSON.stringify(advisory?.severity)} (expected one of ${[...KNOWN_SEVERITIES].join(", ")})`,
      );
    }
  }
  return report;
}

const allowlist = readAllowlist(options.allowlist);
const report = readReport();

const findings = Object.values(report.advisories)
  .filter((advisory) => FAILING_SEVERITIES.has(advisory.severity))
  .map((advisory) => ({
    // pnpm may join several ids with ", " when it merges advisories.
    ids: String(advisory.github_advisory_id ?? "")
      .split(",")
      .map(normaliseId)
      .filter(Boolean),
    package: advisory.module_name,
    severity: advisory.severity,
    title: advisory.title ?? "",
    url: advisory.url ?? "",
  }));

const used = new Set();
const unaccepted = [];
for (const finding of findings) {
  const index = allowlist.findIndex(
    (entry) =>
      entry.package === finding.package && finding.ids.includes(normaliseId(entry.advisory)),
  );
  if (index === -1) unaccepted.push(finding);
  else used.add(index);
}
const expired = allowlist.filter((entry) => entry.reviewBy < today);
const latestReviewBy = new Date(Date.parse(`${today}T00:00:00Z`) + MAX_REVIEW_DAYS * 86_400_000)
  .toISOString()
  .slice(0, 10);
const tooFar = allowlist.filter((entry) => entry.reviewBy > latestReviewBy);

// Hidden advisories. pnpm counts every advisory in metadata.vulnerabilities
// before it applies its own ignore list (auditConfig.ignoreGhsas), and
// --audit-level high drops only low and moderate ones from the list. So the
// high and critical counts must equal the high and critical advisories listed.
// This was chosen over refusing any auditConfig.ignoreGhsas setting because
// it checks what pnpm actually did, wherever the setting came from (the
// workspace file, a user or global config), with no YAML parsing here, and
// it fails only when an ignore entry really hid a high or critical finding.
const listed = { high: 0, critical: 0 };
for (const advisory of Object.values(report.advisories)) {
  if (advisory.severity in listed) listed[advisory.severity] += 1;
}
const hidden = [...FAILING_SEVERITIES].filter(
  (severity) => report.metadata.vulnerabilities[severity] !== listed[severity],
);
const unused = allowlist.filter((_, index) => !used.has(index));

const problems = [];
for (const finding of unaccepted) {
  problems.push(
    `${finding.severity.toUpperCase()} finding not on the allowlist: ${finding.ids.join(", ") || "(no GHSA id)"} in ${finding.package}: ${finding.title} ${finding.url}`.trim(),
  );
}
for (const severity of hidden) {
  problems.push(
    `pnpm counted ${report.metadata.vulnerabilities[severity]} ${severity} advisories but listed ${listed[severity]}: some were hidden, most likely by auditConfig.ignoreGhsas (pnpm's own ignore list, in pnpm-workspace.yaml). Remove them there and accept them in scripts/audit-allowlist.json instead, with a reason and a review-by date.`,
  );
}
for (const entry of tooFar) {
  problems.push(
    `allowlist entry's review-by date (${entry.reviewBy}) is more than ${MAX_REVIEW_DAYS} days ahead (latest allowed: ${latestReviewBy}): ${entry.advisory} in ${entry.package}. Set an earlier date.`,
  );
}
for (const entry of expired) {
  problems.push(
    `allowlist entry past its review-by date (${entry.reviewBy}): ${entry.advisory} in ${entry.package}. Fix the finding, or review the reason and set a new date.`,
  );
}
for (const entry of unused) {
  problems.push(
    `allowlist entry no longer needed (no high or critical finding matches it): ${entry.advisory} in ${entry.package}. Delete it.`,
  );
}

if (problems.length) {
  for (const problem of problems) console.error(problem);
  console.error(
    `\nFix a finding by upgrading the package (or an override in pnpm-workspace.yaml, with its reason). Accept one only as a reviewed entry in scripts/audit-allowlist.json with a reason and a review-by date. See ${DOC}.`,
  );
  process.exit(1);
}

const counts = report.metadata?.vulnerabilities ?? {};
console.log(
  `audit ok: 0 unaccepted high or critical findings, ${allowlist.length} allowlist entries (all in date and used). ` +
    `Report counts: critical ${counts.critical ?? 0}, high ${counts.high ?? 0}, moderate ${counts.moderate ?? 0}, low ${counts.low ?? 0}.`,
);
process.exit(0);
