/**
 * Gate manifest (E07, issue #8): a fixed list of everything the offline
 * gate (`pnpm eval:gate`) reads, each with a content fingerprint (a SHA-256
 * hash), plus the settings and model names it runs with. Committed next to
 * the other evidence, it says exactly what a gate result was produced from;
 * `--check` fails when any of those inputs changed and the manifest was not
 * regenerated, so a changed input can never pass unnoticed.
 *
 * Nothing here runs a case or changes a score: it only reads files.
 *
 * Which files: the code is found by following the imports from the gate's
 * entry points (the same files Node loads; type-only imports are skipped
 * because they are erased before running). Files read while running rather
 * than imported (the domain pack, its sample data, the installation file,
 * the accepted config fingerprint) cannot be found that way, so they are
 * listed by name with a reason. Third-party packages are pinned by the
 * lockfile, which is listed too.
 *
 * Some files the gate looks for are optional and do not exist today (for
 * example an installation's own tools.json). They are listed as "expected
 * absent": if one appears, the gate would read it and could give a
 * different result, so the manifest refuses to be written or checked until
 * it is removed or moved into the pinned list.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";

export const GATE_MANIFEST_SCHEMA_VERSION = 1;

export interface NamedInput {
  /** Path relative to the root (`eunomia/`), with forward slashes. */
  path: string;
  /** Why the gate reads it, in plain English. */
  reason: string;
}

/** An optional file or folder the gate looks for; today it must not exist. */
export interface ExpectedAbsent {
  /** Path relative to the root (`eunomia/`), with forward slashes. */
  path: string;
  /** What the gate would do with it if it existed, in plain English. */
  reason: string;
}

export interface GateManifestSpec {
  /** Absolute path of the folder all paths are relative to (`eunomia/`). */
  root: string;
  /** Files the gate starts from; every file they import is followed. */
  entryPoints: string[];
  /** Workspace package name -> its folder, relative to the root. */
  workspacePackages: Record<string, string>;
  /** Files read while running (not imported), each with a reason. */
  dataFiles: NamedInput[];
  /** Files that decide how the gate is installed and started, each with a reason. */
  configFiles: NamedInput[];
  /** Optional files or folders the gate looks for that must not exist. */
  expectedAbsent?: ExpectedAbsent[];
  /** Settings, model names and environment, already worked out by the caller. */
  details: Record<string, unknown>;
}

export interface ManifestFile {
  path: string;
  kind: "code" | "data" | "config";
  sha256: string;
  reason?: string;
}

export interface GateManifest {
  manifest: "eunomia-offline-gate-inputs";
  schemaVersion: number;
  regenerate: string;
  check: string;
  entryPoints: string[];
  expectedAbsent: ExpectedAbsent[];
  inputs: {
    count: number;
    /** One hash over every file's path and hash, so two manifests can be compared at a glance. */
    combinedSha256: string;
    hashing: string;
    files: ManifestFile[];
  };
  [section: string]: unknown;
}

function toPosix(path: string): string {
  return path.split(sep).join(posix.sep);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * The SHA-256 of a text file with Windows line endings (CRLF) read as Unix
 * ones (LF), so a checkout on Windows gives the same hash as one on Linux.
 */
export function hashText(content: string | Buffer): string {
  const text = typeof content === "string" ? content : content.toString("utf8");
  return createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");
}

/**
 * The module names a file loads at run time: `import ... from "x"`,
 * `export ... from "x"`, `import "x"` and `import("x")`. Statements that
 * import only types (`import type`, `export type`) are skipped: TypeScript
 * removes them, so they load nothing. Only statements that start a line
 * count, so example code inside comments is not read as an import.
 */
export function importSpecifiers(source: string): string[] {
  const found: string[] = [];
  const statement = /^[ \t]*(import|export)\b([^;]*?)\bfrom\s*["']([^"']+)["']/gms;
  for (const match of source.matchAll(statement)) {
    const head = match[2] ?? "";
    if (/^\s+type\b/.test(head)) continue;
    found.push(match[3] as string);
  }
  for (const match of source.matchAll(/^[ \t]*import\s*["']([^"']+)["']/gm)) {
    found.push(match[1] as string);
  }
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
    found.push(match[1] as string);
  }
  return found;
}

function resolveFilePath(candidate: string): string | null {
  if (/\.(ts|mts|mjs|json)$/.test(candidate) && isFile(candidate)) return candidate;
  if (candidate.endsWith(".js")) {
    const asTs = `${candidate.slice(0, -3)}.ts`;
    if (isFile(asTs)) return asTs;
    if (isFile(candidate)) return candidate;
  }
  if (isFile(`${candidate}.ts`)) return `${candidate}.ts`;
  if (isFile(join(candidate, "index.ts"))) return join(candidate, "index.ts");
  return null;
}

interface PackageJson {
  main?: string;
  exports?: Record<string, string | { default?: string }>;
}

function resolveWorkspaceSpecifier(
  root: string,
  specifier: string,
  workspacePackages: Record<string, string>,
): string | null {
  const name = Object.keys(workspacePackages)
    .filter((candidate) => specifier === candidate || specifier.startsWith(`${candidate}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (name === undefined) return null;
  const packageDir = join(root, workspacePackages[name] as string);
  const packageJson = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8"),
  ) as PackageJson;
  const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;
  if (subpath === ".") {
    if (!packageJson.main) return null;
    return resolveFilePath(join(packageDir, packageJson.main));
  }
  for (const [key, target] of Object.entries(packageJson.exports ?? {})) {
    const targetPath = typeof target === "string" ? target : target.default;
    if (targetPath === undefined) continue;
    if (key === subpath) return resolveFilePath(join(packageDir, targetPath));
    if (key.includes("*")) {
      const [prefix, suffix] = key.split("*") as [string, string];
      if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
        const middle = subpath.slice(prefix.length, subpath.length - suffix.length);
        return resolveFilePath(join(packageDir, targetPath.replace("*", middle)));
      }
    }
  }
  return null;
}

/**
 * Every file of this repository the entry points load, following imports
 * file by file. Third-party and Node built-in modules are not followed
 * (the lockfile pins them). An import of a relative path or a workspace
 * package that cannot be found is an error, so a gap never goes unnoticed.
 */
export function collectImportedFiles(
  root: string,
  entryPoints: string[],
  workspacePackages: Record<string, string>,
): string[] {
  const seen = new Set<string>();
  const pending = entryPoints.map((entry) => join(root, entry));
  while (pending.length > 0) {
    const file = pending.pop() as string;
    if (seen.has(file)) continue;
    if (!isFile(file)) {
      throw new Error(`gate manifest: entry point not found: ${toPosix(relative(root, file))}`);
    }
    seen.add(file);
    if (file.endsWith(".json")) continue;
    for (const specifier of importSpecifiers(readFileSync(file, "utf8"))) {
      let resolved: string | null = null;
      if (specifier.startsWith(".")) {
        resolved = resolveFilePath(join(dirname(file), specifier));
      } else if (Object.keys(workspacePackages).some((name) => specifier.startsWith(name))) {
        resolved = resolveWorkspaceSpecifier(root, specifier, workspacePackages);
      } else {
        continue;
      }
      if (resolved === null) {
        throw new Error(
          `gate manifest: cannot resolve "${specifier}" imported by ${toPosix(relative(root, file))}`,
        );
      }
      if (!seen.has(resolved)) pending.push(resolved);
    }
  }
  return [...seen].map((file) => toPosix(relative(root, file))).sort();
}

function hashFile(root: string, path: string): string {
  const absolute = join(root, path);
  if (!isFile(absolute)) {
    throw new Error(`gate manifest: pinned file not found: ${path}`);
  }
  return hashText(readFileSync(absolute));
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function buildGateManifest(spec: GateManifestSpec): GateManifest {
  const named = new Map<string, ManifestFile>();
  for (const input of spec.configFiles) {
    named.set(input.path, {
      path: input.path,
      kind: "config",
      sha256: hashFile(spec.root, input.path),
      reason: input.reason,
    });
  }
  for (const input of spec.dataFiles) {
    named.set(input.path, {
      path: input.path,
      kind: "data",
      sha256: hashFile(spec.root, input.path),
      reason: input.reason,
    });
  }
  const code = collectImportedFiles(spec.root, spec.entryPoints, spec.workspacePackages)
    .filter((path) => !named.has(path))
    .map((path): ManifestFile => ({ path, kind: "code", sha256: hashFile(spec.root, path) }));
  const files = [...named.values(), ...code].sort(byPath);
  const combinedSha256 = createHash("sha256")
    .update(files.map((file) => `${file.sha256}  ${file.path}\n`).join(""))
    .digest("hex");
  return {
    manifest: "eunomia-offline-gate-inputs",
    schemaVersion: GATE_MANIFEST_SCHEMA_VERSION,
    regenerate: "pnpm eval:manifest",
    check: "pnpm eval:manifest --check",
    entryPoints: [...spec.entryPoints].sort(),
    expectedAbsent: [...(spec.expectedAbsent ?? [])].sort(byPath),
    inputs: {
      count: files.length,
      combinedSha256,
      hashing:
        "SHA-256 (a 64-character fingerprint that changes if any character of the file changes) of each file's text, with Windows line endings (CRLF) read as Unix ones (LF)",
      files,
    },
    ...spec.details,
  };
}

/**
 * The expected-absent entries that exist now (file or folder), in path
 * order. Empty when none does.
 */
export function presentExpectedAbsent(root: string, entries: ExpectedAbsent[]): ExpectedAbsent[] {
  return entries.filter((entry) => existsSync(join(root, entry.path))).sort(byPath);
}

/**
 * What to tell a person when expected-absent files exist: one line per
 * file, naming it and what the gate would do with it, then how to fix it.
 * Empty when none exists.
 */
export function describePresentExpectedAbsent(present: ExpectedAbsent[]): string[] {
  if (present.length === 0) return [];
  return [
    `${present.length} file(s) the gate must not find exist now; the gate would read them and its result could change:`,
    ...present.map((entry) => `- ${entry.path}: ${entry.reason}`),
    "To fix: delete the file(s) if they are stray. If the gate should now read one, move it from EXPECTED_ABSENT (packages/evals/src/gate-expected-absent.ts) to DATA_FILES (packages/evals/src/gate-manifest-cli.ts), then run pnpm eval:manifest and commit the manifest.",
  ];
}

/** The manifest as written to disk: two-space JSON with a final newline, so it is byte-stable. */
export function serialiseGateManifest(manifest: GateManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * What differs between the committed manifest and a fresh one, in words a
 * person can act on. Empty when they match.
 */
export function describeManifestDrift(committedText: string, current: GateManifest): string[] {
  let committed: GateManifest;
  try {
    committed = JSON.parse(committedText) as GateManifest;
  } catch {
    return ["the committed manifest is not valid JSON"];
  }
  const problems: string[] = [];
  const before = new Map((committed.inputs?.files ?? []).map((file) => [file.path, file]));
  const after = new Map(current.inputs.files.map((file) => [file.path, file]));
  for (const [path, file] of after) {
    const old = before.get(path);
    if (old === undefined) problems.push(`new input not in the manifest: ${path}`);
    else if (old.sha256 !== file.sha256) problems.push(`input changed: ${path}`);
    else if (old.kind !== file.kind || old.reason !== file.reason) {
      problems.push(`input description changed: ${path}`);
    }
  }
  for (const path of before.keys()) {
    if (!after.has(path)) problems.push(`input no longer read by the gate: ${path}`);
  }
  const sections = new Set([...Object.keys(committed), ...Object.keys(current)]);
  sections.delete("inputs");
  for (const section of [...sections].sort()) {
    if (JSON.stringify(committed[section]) !== JSON.stringify(current[section])) {
      problems.push(`section changed: ${section}`);
    }
  }
  if (problems.length === 0 && committedText !== serialiseGateManifest(current)) {
    problems.push("the manifest file's layout differs from what the generator writes");
  }
  return problems;
}
