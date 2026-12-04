import { appendFile } from "node:fs/promises";
import { runEvalCli, writeEvalCliJson } from "./cli-runtime.js";
import {
  classifyChangedPathsForEvalTarget,
  parseChangedPathEvalTargetArgs,
  readChangedPathsFromGitRange,
} from "./changed-path-eval-target.js";

async function main(): Promise<void> {
  const args = parseChangedPathEvalTargetArgs(process.argv.slice(2));

  const changedPaths =
    args.baseRef !== null && args.headRef !== null
      ? readChangedPathsFromGitRange(args.baseRef, args.headRef)
      : args.changedPaths;

  const result = classifyChangedPathsForEvalTarget(changedPaths);

  writeEvalCliJson({
    target: result.target,
    reasons: result.reasons,
    allPaths: result.allPaths,
    consideredPaths: result.consideredPaths,
    ignoredPaths: result.ignoredPaths,
    consideredCount: result.consideredPaths.length,
    ignoredCount: result.ignoredPaths.length,
  });

  if (args.githubOutputPath !== null) {
    await appendFile(
      args.githubOutputPath,
      [
        `eval_target=${result.target}`,
        `eval_target_considered_count=${result.consideredPaths.length}`,
        `eval_target_ignored_count=${result.ignoredPaths.length}`,
      ].join("\n") + "\n",
      "utf8",
    );
  }
}

runEvalCli(main);
