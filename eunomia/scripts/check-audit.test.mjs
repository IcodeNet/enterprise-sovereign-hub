/**
 * Tests for scripts/check-audit.mjs, the E10 dependency audit check that CI
 * runs on every pull request. Each test writes a small fake `pnpm audit
 * --json` report and an allowlist into a temporary folder and runs the
 * script on them with --input, --allowlist and a fixed --today, so no network
 * call is made and the real allowlist is never read or changed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-audit.mjs", import.meta.url));
const TODAY = "2026-12-14";

/** One advisory as pnpm 11 writes it in `pnpm audit --json`. */
function advisory(id, ghsa, moduleName, severity) {
  return {
    id,
    title: `Example ${severity} weakness in ${moduleName}`,
    module_name: moduleName,
    vulnerable_versions: "<1.2.3",
    patched_versions: ">=1.2.3",
    severity,
    cwe: "",
    github_advisory_id: ghsa,
    url: `https://github.com/advisories/${ghsa}`,
    findings: [{ version: "1.0.0", paths: [`apps__api>${moduleName}`] }],
  };
}

/** Runs the script on a report (list of advisories) and an allowlist. */
function check(advisories, accepted = []) {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  const report = join(dir, "report.json");
  const allowlist = join(dir, "allowlist.json");
  writeFileSync(
    report,
    JSON.stringify({
      advisories: Object.fromEntries(advisories.map((a) => [String(a.id), a])),
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } },
    }),
  );
  writeFileSync(allowlist, JSON.stringify({ accepted }));
  const run = spawnSync(
    process.execPath,
    [SCRIPT, "--input", report, "--allowlist", allowlist, "--today", TODAY],
    { encoding: "utf8" },
  );
  rmSync(dir, { recursive: true, force: true });
  return run;
}

const HIGH = advisory(1001, "GHSA-aaaa-bbbb-cccc", "left-pad", "high");
const CRITICAL = advisory(1002, "GHSA-dddd-eeee-ffff", "right-pad", "critical");
const entryFor = (a, reviewBy = "2027-01-31") => ({
  advisory: a.github_advisory_id,
  package: a.module_name,
  reason: "Test: the weak function is never called; fix waits for the parent's release.",
  reviewBy,
});

test("a clean report with an empty allowlist passes", () => {
  const run = check([]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /audit ok: 0 unaccepted/);
});

test("a high finding not on the allowlist fails", () => {
  const run = check([HIGH]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /HIGH finding not on the allowlist: GHSA-AAAA-BBBB-CCCC in left-pad/);
  assert.match(run.stderr, /18-e10-deployment-inventory\.md/);
});

test("a critical finding not on the allowlist fails", () => {
  const run = check([CRITICAL]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /CRITICAL finding not on the allowlist/);
});

test("an allowlisted high finding passes", () => {
  const run = check([HIGH], [entryFor(HIGH)]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 allowlist entries/);
});

test("an entry is honoured on its review-by day itself", () => {
  const run = check([HIGH], [entryFor(HIGH, TODAY)]);
  assert.equal(run.status, 0, run.stderr);
});

test("an entry for the right advisory but another package does not cover it", () => {
  const run = check([HIGH], [{ ...entryFor(HIGH), package: "other-pkg" }]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /HIGH finding not on the allowlist/);
  assert.match(run.stderr, /no longer needed.*other-pkg/);
});

test("an expired entry fails even though its finding still exists", () => {
  const run = check([HIGH], [entryFor(HIGH, "2026-12-13")]);
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /past its review-by date \(2026-12-13\): GHSA-aaaa-bbbb-cccc in left-pad/,
  );
});

test("an unused entry fails", () => {
  const run = check([], [entryFor(HIGH)]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no longer needed .*GHSA-aaaa-bbbb-cccc in left-pad\. Delete it\./);
});

test("low and moderate findings do not fail", () => {
  const run = check([
    advisory(2001, "GHSA-1111-2222-3333", "slow-lib", "low"),
    advisory(2002, "GHSA-4444-5555-6666", "meh-lib", "moderate"),
  ]);
  assert.equal(run.status, 0, run.stderr);
});

test("an entry for a finding that is only moderate is unused and fails", () => {
  const moderate = advisory(2003, "GHSA-7777-8888-9999", "meh-lib", "moderate");
  const run = check([moderate], [entryFor(moderate)]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no longer needed/);
});

test("an entry missing its reason is a usage error", () => {
  const { reason: _reason, ...noReason } = entryFor(HIGH);
  const run = check([HIGH], [noReason]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /needs a non-empty "reason"/);
});

test("an entry with an impossible review-by date is a usage error", () => {
  const run = check([HIGH], [entryFor(HIGH, "2027-02-30")]);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /"reviewBy" must be a date/);
});

test("an audit that could not reach the registry fails with exit 3, not a pass", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-"));
  const report = join(dir, "report.json");
  const allowlist = join(dir, "allowlist.json");
  writeFileSync(report, JSON.stringify({ error: { code: "pnpm", message: "fetch failed" } }));
  writeFileSync(allowlist, JSON.stringify({ accepted: [] }));
  const run = spawnSync(process.execPath, [SCRIPT, "--input", report, "--allowlist", allowlist], {
    encoding: "utf8",
  });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /could not be run: pnpm reported an error: fetch failed/);
});

test("an unknown argument is a usage error", () => {
  const run = spawnSync(process.execPath, [SCRIPT, "--nope"], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /unknown argument: --nope/);
});
