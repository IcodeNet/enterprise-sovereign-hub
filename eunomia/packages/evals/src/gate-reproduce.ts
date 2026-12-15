/**
 * Reproducibility check for the offline gate (E07, issue #8). Two gate runs
 * from the same inputs must give the same report, apart from what a run
 * cannot help changing: the time it ran (timestamps, and run ids and file
 * names built from the time) and the folder it wrote to. This file removes
 * only those, then compares everything else, scores included, value by
 * value. It never edits a score: a difference in any other field is reported.
 */
import { createHash } from "node:crypto";
import { EXPECTED_ABSENT } from "./gate-expected-absent.js";
import {
  describePresentExpectedAbsent,
  presentExpectedAbsent,
  type ExpectedAbsent,
} from "./gate-manifest.js";

/** An ISO 8601 UTC time as the gate writes it, with ':' or '-' between hours, minutes and seconds. */
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}[:-]\d{2}[:-]\d{2}(?:\.\d{1,3})?Z/g;

export const TIME_PLACEHOLDER = "<time>";
export const RUN_DIR_PLACEHOLDER = "<run-dir>";

/** The report with times and the run's own folder replaced by fixed placeholders; nothing else changes. */
export function normaliseGateReport(value: unknown, runDir: string): unknown {
  if (typeof value === "string") {
    return value.split(runDir).join(RUN_DIR_PLACEHOLDER).replace(ISO_TIME, TIME_PLACEHOLDER);
  }
  if (Array.isArray(value)) return value.map((item) => normaliseGateReport(item, runDir));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normaliseGateReport(item, runDir)]),
    );
  }
  return value;
}

/** JSON with object keys in sorted order, so key order never counts as a difference. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function reportSha256(normalised: unknown): string {
  return createHash("sha256").update(canonicalJson(normalised)).digest("hex");
}

/** Where two normalised reports differ, as dotted paths (for example `offline.summary.passRate`). */
export function reportDifferences(a: unknown, b: unknown, path = "", out: string[] = []): string[] {
  if (canonicalJson(a) === canonicalJson(b)) return out;
  const bothObjects = a !== null && b !== null && typeof a === "object" && typeof b === "object";
  if (!bothObjects || Array.isArray(a) !== Array.isArray(b)) {
    out.push(path || "(whole report)");
    return out;
  }
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  for (const key of [...keys].sort()) {
    reportDifferences(
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
      path ? `${path}.${key}` : key,
      out,
    );
  }
  return out;
}

/**
 * Why `pnpm eval:reproduce` must not run, as lines for a person: each file
 * the gate must not find that exists under `root` (the `eunomia/` folder),
 * for example a stray packages/evals/data/maintenance.json, and how to fix
 * it. Empty when the runs may go ahead.
 */
export function reproduceRefusal(
  root: string,
  entries: ExpectedAbsent[] = EXPECTED_ABSENT,
): string[] {
  return describePresentExpectedAbsent(presentExpectedAbsent(root, entries));
}
