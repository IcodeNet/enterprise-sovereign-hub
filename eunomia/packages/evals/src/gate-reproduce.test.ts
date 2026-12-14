import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withTempDir } from "./test-temp-dir.js";
import {
  canonicalJson,
  normaliseGateReport,
  reportDifferences,
  reportSha256,
  reproduceRefusal,
} from "./gate-reproduce.js";

const runDir = "/tmp/eunomia-gate-run-abc123";

function report(dir: string, time: string, passRate: number): unknown {
  return {
    gatePassed: true,
    offline: {
      summary: { passRate, results: [{ id: "case-1", passed: true }] },
      onlineEvent: { timestamp: time },
      evalDashboardsArtifact: {
        outputPath: `${dir}/eval-report-artifacts/baseline-${time.replaceAll(":", "-")}.json`,
        runId: `baseline-${time}`,
      },
    },
  };
}

test("two runs that differ only in time and folder normalise to the same report", () => {
  const a = normaliseGateReport(report(runDir, "2026-12-13T09:45:18.370Z", 1), runDir);
  const b = normaliseGateReport(
    report("/tmp/eunomia-gate-run-xyz789", "2026-12-14T10:00:00.001Z", 1),
    "/tmp/eunomia-gate-run-xyz789",
  );
  assert.deepEqual(reportDifferences(a, b), []);
  assert.equal(reportSha256(a), reportSha256(b));
  assert.match(canonicalJson(a), /baseline-<time>\.json/);
  assert.match(canonicalJson(a), /<run-dir>\/eval-report-artifacts/);
});

test("a score difference is never set aside", () => {
  const a = normaliseGateReport(report(runDir, "2026-12-13T09:45:18.370Z", 1), runDir);
  const b = normaliseGateReport(report(runDir, "2026-12-13T09:45:18.370Z", 0.9), runDir);
  assert.deepEqual(reportDifferences(a, b), ["offline.summary.passRate"]);
  assert.notEqual(reportSha256(a), reportSha256(b));
});

test("key order does not count as a difference; list order does", () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.deepEqual(reportDifferences({ list: [1, 2] }, { list: [2, 1] }), ["list.0", "list.1"]);
});

test("numbers and dates that are not ISO times are left alone", () => {
  const value = normaliseGateReport({ note: "limit from 1 December 2025", n: 120000 }, runDir);
  assert.deepEqual(value, { note: "limit from 1 December 2025", n: 120000 });
});

test("reproduce refuses, naming it, while a stray maintenance.json exists", async () => {
  await withTempDir("gate-reproduce-", async (root) => {
    assert.deepEqual(reproduceRefusal(root), []);
    await mkdir(join(root, "packages/evals/data"), { recursive: true });
    await writeFile(join(root, "packages/evals/data/maintenance.json"), "{}\n", "utf8");
    const lines = reproduceRefusal(root);
    assert.ok(lines.some((line) => line.startsWith("- packages/evals/data/maintenance.json: ")));
    assert.match(lines.at(-1) as string, /^To fix: /);
  });
});
