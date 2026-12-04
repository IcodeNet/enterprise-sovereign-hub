import { runEvalCli, writeEvalCliJson } from "./cli-runtime.js";
import {
  assertJevComparisonNoRegression,
  runJevParadigmComparison,
} from "./jev-paradigm-compare-core.js";

async function main(): Promise<void> {
  const comparison = await runJevParadigmComparison();
  writeEvalCliJson(comparison);
  assertJevComparisonNoRegression(comparison.before, comparison.after);
}

runEvalCli(main);
