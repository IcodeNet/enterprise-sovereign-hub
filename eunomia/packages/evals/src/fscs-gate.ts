/**
 * Runs the eval-dashboards gate once per model. `check` treats a folder as a
 * history and judges only its newest report, so three models' reports in one
 * folder were gated as one: only the last model counted, and another model's
 * failure was silently ignored. Each model now has its own folder and its own
 * verdict, and the run is blocked if any model is.
 */
import { resolve } from "node:path";

export interface ModelGateResult {
  blocked: boolean;
  output: string;
}

export interface GateVerdict {
  blocked: boolean;
  blockedModels: string[];
  outputs: Record<string, string>;
}

export function modelReportDir(runDir: string, model: string): string {
  return resolve(runDir, model.replace(/[^a-zA-Z0-9._-]/g, "-"));
}

export function checkEveryModel(
  runDir: string,
  models: string[],
  check: (dir: string) => ModelGateResult,
): GateVerdict {
  const outputs: Record<string, string> = {};
  const blockedModels: string[] = [];
  for (const model of models) {
    const result = check(modelReportDir(runDir, model));
    outputs[model] = result.output;
    if (result.blocked) blockedModels.push(model);
  }
  return { blocked: blockedModels.length > 0, blockedModels, outputs };
}
