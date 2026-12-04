import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import {
  classifyChangedPathsForEvalTarget,
  isNonBehavioralEvalPath,
  parseChangedPathEvalTargetArgs,
  readChangedPathsFromGitRange,
} from "./changed-path-eval-target.js";

test("isNonBehavioralEvalPath excludes docs and test-only files", () => {
  assert.equal(isNonBehavioralEvalPath("docs/Day 64: Example.md"), true);
  assert.equal(isNonBehavioralEvalPath("packages/evals/src/gate-policy.test.ts"), true);
  assert.equal(isNonBehavioralEvalPath("apps/web/app/chat/page.tsx"), true);
  assert.equal(isNonBehavioralEvalPath("package.json"), false);
  assert.equal(isNonBehavioralEvalPath("pnpm-lock.yaml"), false);
  assert.equal(isNonBehavioralEvalPath("apps/api/src/routes/chat.ts"), false);
});

test("classifyChangedPathsForEvalTarget returns skip when all paths are non-behavioral", () => {
  const result = classifyChangedPathsForEvalTarget([
    "docs/Day 64: Example.md",
    "packages/evals/src/gate-policy.test.ts",
  ]);

  assert.equal(result.target, "skip");
  assert.equal(result.consideredPaths.length, 0);
  assert.equal(result.ignoredPaths.length, 2);
});

test("classifyChangedPathsForEvalTarget returns judge when only eval package logic changed", () => {
  const result = classifyChangedPathsForEvalTarget([
    "packages/evals/src/offline-gate-runner.ts",
    "packages/evals/src/gate-policy.ts",
  ]);

  assert.equal(result.target, "judge");
  assert.deepEqual(result.consideredPaths, [
    "packages/evals/src/offline-gate-runner.ts",
    "packages/evals/src/gate-policy.ts",
  ]);
});

test("classifyChangedPathsForEvalTarget returns both when eval and agent/runtime paths changed", () => {
  const result = classifyChangedPathsForEvalTarget([
    "packages/evals/src/offline-gate-runner.ts",
    "apps/api/src/routes/chat.ts",
  ]);

  assert.equal(result.target, "both");
});

test("classifyChangedPathsForEvalTarget returns agent when runtime-only paths changed", () => {
  const result = classifyChangedPathsForEvalTarget([
    "apps/api/src/routes/chat.ts",
    "packages/tools/src/eunomia-tools.ts",
  ]);

  assert.equal(result.target, "agent");
});

test("classifyChangedPathsForEvalTarget treats dependency manifest changes as behavioral", () => {
  const result = classifyChangedPathsForEvalTarget(["package.json", "pnpm-lock.yaml"]);

  assert.equal(result.target, "both");
  assert.equal(result.consideredPaths.length, 2);
  assert.equal(result.ignoredPaths.length, 0);
});

test("parseChangedPathEvalTargetArgs parses explicit changed paths", () => {
  const parsed = parseChangedPathEvalTargetArgs([
    "--changed-path",
    "apps/api/src/routes/chat.ts",
    "--changed-path",
    "packages/evals/src/offline-gate-runner.ts",
    "--github-output",
    "/tmp/out.txt",
  ]);

  assert.deepEqual(parsed.changedPaths, [
    "apps/api/src/routes/chat.ts",
    "packages/evals/src/offline-gate-runner.ts",
  ]);
  assert.equal(parsed.baseRef, null);
  assert.equal(parsed.headRef, null);
  assert.equal(parsed.githubOutputPath, "/tmp/out.txt");
});

test("parseChangedPathEvalTargetArgs requires base/head together", () => {
  assert.throws(() => parseChangedPathEvalTargetArgs(["--base", "HEAD~1"]));
});

test("readChangedPathsFromGitRange includes deleted behavioral files", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "eunomia-eval-target-delete-"));

  try {
    execFileSync("git", ["init"], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["config", "user.email", "ci@example.com"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: repoRoot, encoding: "utf8" });

    const eunomiaRoot = join(repoRoot, "eunomia");
    const behavioralPath = "apps/api/src/routes/temp-route.ts";
    const behavioralAbsolutePath = join(eunomiaRoot, behavioralPath);
    const evalsCwd = join(eunomiaRoot, "packages/evals");
    await mkdir(evalsCwd, { recursive: true });
    await mkdir(dirname(behavioralAbsolutePath), { recursive: true });
    await writeFile(behavioralAbsolutePath, "export const marker = true;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["commit", "-m", "add behavioral file"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const baseRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    execFileSync("git", ["rm", join("eunomia", behavioralPath)], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    execFileSync("git", ["commit", "-m", "delete behavioral file"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const headRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    const originalCwd = process.cwd();
    process.chdir(evalsCwd);
    try {
      const changedPaths = readChangedPathsFromGitRange(baseRef, headRef);
      assert.ok(changedPaths.includes(behavioralPath));
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("readChangedPathsFromGitRange from packages/evals keeps eunomia-relative paths", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "eunomia-eval-target-relative-"));

  try {
    execFileSync("git", ["init"], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["config", "user.email", "ci@example.com"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: repoRoot, encoding: "utf8" });

    const eunomiaRoot = join(repoRoot, "eunomia");
    const evalPath = "packages/evals/src/temp-route.ts";
    const apiPath = "apps/api/src/route-temp.ts";
    const evalAbsolutePath = join(eunomiaRoot, evalPath);
    const apiAbsolutePath = join(eunomiaRoot, apiPath);
    const evalsCwd = join(eunomiaRoot, "packages/evals");
    await mkdir(dirname(evalAbsolutePath), { recursive: true });
    await mkdir(dirname(apiAbsolutePath), { recursive: true });
    await writeFile(evalAbsolutePath, "export const marker = true;\n", "utf8");
    await writeFile(apiAbsolutePath, "export const apiMarker = true;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["commit", "-m", "add relative path fixture"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const baseRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    await writeFile(evalAbsolutePath, "export const marker = false;\n", "utf8");
    await writeFile(apiAbsolutePath, "export const apiMarker = false;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["commit", "-m", "change relative path fixture"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const headRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    const originalCwd = process.cwd();
    process.chdir(evalsCwd);
    try {
      const changedPaths = readChangedPathsFromGitRange(baseRef, headRef);
      assert.ok(changedPaths.includes(evalPath));
      assert.ok(changedPaths.includes(apiPath));
      assert.equal(
        changedPaths.some((path) => path.startsWith("eunomia/")),
        false,
      );
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("readChangedPathsFromGitRange with --no-renames avoids skipping behavioral-to-doc moves", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "eunomia-eval-target-rename-"));

  try {
    execFileSync("git", ["init"], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["config", "user.email", "ci@example.com"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: repoRoot, encoding: "utf8" });

    const eunomiaRoot = join(repoRoot, "eunomia");
    const fromPath = "apps/api/src/routes/temp-route.ts";
    const toPath = "docs/temp-route.md";
    const fromAbsolutePath = join(eunomiaRoot, fromPath);
    await mkdir(dirname(fromAbsolutePath), { recursive: true });
    await writeFile(fromAbsolutePath, "export const marker = true;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoRoot, encoding: "utf8" });
    execFileSync("git", ["commit", "-m", "add rename fixture"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const baseRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    const toAbsolutePath = join(eunomiaRoot, toPath);
    await mkdir(dirname(toAbsolutePath), { recursive: true });
    execFileSync("git", ["mv", fromAbsolutePath, toAbsolutePath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    execFileSync("git", ["commit", "-m", "move behavioral file into docs"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const headRef = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();

    const evalsCwd = join(eunomiaRoot, "packages/evals");
    await mkdir(evalsCwd, { recursive: true });
    const originalCwd = process.cwd();
    process.chdir(evalsCwd);
    try {
      const changedPaths = readChangedPathsFromGitRange(baseRef, headRef);
      assert.ok(changedPaths.includes(fromPath));
      assert.ok(changedPaths.includes(toPath));

      const classification = classifyChangedPathsForEvalTarget(changedPaths);
      assert.notEqual(classification.target, "skip");
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});
