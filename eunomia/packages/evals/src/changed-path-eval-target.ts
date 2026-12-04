import { execFileSync } from "node:child_process";

export const EVAL_TARGET_VALUES = ["skip", "judge", "agent", "both"] as const;
export type EvalTarget = (typeof EVAL_TARGET_VALUES)[number];

export interface ChangedPathEvalTargetResult {
  target: EvalTarget;
  allPaths: string[];
  consideredPaths: string[];
  ignoredPaths: string[];
  reasons: string[];
}

export interface ChangedPathEvalTargetArgs {
  changedPaths: string[];
  baseRef: string | null;
  headRef: string | null;
  githubOutputPath: string | null;
}

const NON_BEHAVIORAL_PATH_PATTERNS: RegExp[] = [
  /^\.github\//,
  /^docs\//,
  /^book\//,
  /^e2e\//,
  /^\.changeset\//,
  /^.*\/__snapshots__\//,
  /^.*\.(md|mdx|txt)$/,
  /^.*\.(test|spec)\.[cm]?[jt]sx?$/,
  /^.*\.snap$/,
  /^tsconfig(\..+)?\.json$/,
  /^eslint\.config\.[cm]?js$/,
  /^oxlintrc\.json$/,
  /^\.prettier(ignore|rc.*)$/,
  /^README\.md$/,
  /^apps\/web\//,
  /^apps\/desktop\//,
];

function normalizeChangedPath(pathValue: string): string {
  return pathValue.replaceAll("\\", "/").replace(/^\.\//, "").trim();
}

export function isNonBehavioralEvalPath(pathValue: string): boolean {
  const normalized = normalizeChangedPath(pathValue);
  if (normalized.length === 0) {
    return true;
  }

  return NON_BEHAVIORAL_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function classifyChangedPathsForEvalTarget(paths: string[]): ChangedPathEvalTargetResult {
  const allPaths = paths.map(normalizeChangedPath).filter((value) => value.length > 0);
  const ignoredPaths = allPaths.filter((path) => isNonBehavioralEvalPath(path));
  const consideredPaths = allPaths.filter((path) => !isNonBehavioralEvalPath(path));

  if (consideredPaths.length === 0) {
    return {
      target: "skip",
      allPaths,
      consideredPaths,
      ignoredPaths,
      reasons: ["all changed paths were non-behavioral for eval target routing"],
    };
  }

  const judgePaths = consideredPaths.filter((path) => path.startsWith("packages/evals/"));
  const agentPaths = consideredPaths.filter(
    (path) =>
      !path.startsWith("packages/evals/") &&
      (path.startsWith("apps/api/") || path.startsWith("packages/") || path.startsWith("apps/")),
  );
  const unknownBehavioralPaths = consideredPaths.filter(
    (path) => !judgePaths.includes(path) && !agentPaths.includes(path),
  );

  const hasJudge = judgePaths.length > 0;
  const hasAgent = agentPaths.length > 0;

  if (unknownBehavioralPaths.length > 0) {
    return {
      target: "both",
      allPaths,
      consideredPaths,
      ignoredPaths,
      reasons: ["encountered behavioral paths outside known eval routing buckets; using both"],
    };
  }

  if (hasJudge && hasAgent) {
    return {
      target: "both",
      allPaths,
      consideredPaths,
      ignoredPaths,
      reasons: ["changed paths touch eval logic and agent runtime logic"],
    };
  }

  if (hasJudge) {
    return {
      target: "judge",
      allPaths,
      consideredPaths,
      ignoredPaths,
      reasons: ["changed paths only touch eval package logic"],
    };
  }

  return {
    target: "agent",
    allPaths,
    consideredPaths,
    ignoredPaths,
    reasons: ["changed paths touch agent/runtime logic only"],
  };
}

export function parseChangedPathEvalTargetArgs(argv: string[]): ChangedPathEvalTargetArgs {
  const changedPaths: string[] = [];
  let baseRef: string | null = null;
  let headRef: string | null = null;
  let githubOutputPath: string | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--") {
      continue;
    }

    if (arg === "--changed-path") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0) {
        throw new Error("[eunomia-evals] --changed-path requires a non-empty value");
      }
      changedPaths.push(value);
      index += 1;
      continue;
    }

    if (arg === "--base") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0) {
        throw new Error("[eunomia-evals] --base requires a non-empty git ref");
      }
      baseRef = value;
      index += 1;
      continue;
    }

    if (arg === "--head") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0) {
        throw new Error("[eunomia-evals] --head requires a non-empty git ref");
      }
      headRef = value;
      index += 1;
      continue;
    }

    if (arg === "--github-output") {
      const value = argv[index + 1];
      if (value === undefined || value.trim().length === 0) {
        throw new Error("[eunomia-evals] --github-output requires a non-empty file path");
      }
      githubOutputPath = value;
      index += 1;
      continue;
    }

    throw new Error(
      "[eunomia-evals] usage: pnpm --filter @eunomia/evals eval:target [--base <git-ref> --head <git-ref> | --changed-path <path> ...] [--github-output <file>]",
    );
  }

  if ((baseRef === null) !== (headRef === null)) {
    throw new Error("[eunomia-evals] --base and --head must be provided together");
  }

  if (changedPaths.length > 0 && baseRef !== null && headRef !== null) {
    throw new Error(
      "[eunomia-evals] provide either --changed-path values or a --base/--head git range, not both",
    );
  }

  return {
    changedPaths,
    baseRef,
    headRef,
    githubOutputPath,
  };
}

export function readChangedPathsFromGitRange(baseRef: string, headRef: string): string[] {
  const gitTopLevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();

  const output = execFileSync(
    "git",
    [
      "diff",
      "--relative=eunomia",
      "--no-renames",
      "--name-only",
      "--diff-filter=ACMRD",
      `${baseRef}...${headRef}`,
    ],
    {
      encoding: "utf8",
      cwd: gitTopLevel,
    },
  );

  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}
