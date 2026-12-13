/**
 * Which runs can be compared (roadmap 8): two runs' results mean the same
 * thing only if everything that shapes them was the same. Anything that
 * differs is named, so a "regression" caused by a changed dataset or prompt
 * is never mistaken for a model getting worse.
 *
 * A setting added to the instance config after records were already being
 * kept (VERSIONS_ADDED_LATER, e.g. verifierSet since 13 December 2026) is
 * unknown on an older record, not different: it is left out of the
 * comparison when either record lacks it, and named by unknownSettings.
 */
import { VERSIONS_ADDED_LATER } from "@eunomia/api/trace/versions.js";

const ADDED_LATER: readonly string[] = VERSIONS_ADDED_LATER;

/** The instance config with any later-added setting the other record lacks taken out. */
function withoutUnknown(
  config: Record<string, string> | undefined,
  other: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!config) return config;
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key]) => !ADDED_LATER.includes(key) || other?.[key] !== undefined,
    ),
  );
}

/** The later-added settings one record did not keep, e.g. ["verifierSet"]. */
export function unknownSettings(a: RunVersions, b: RunVersions): string[] {
  return ADDED_LATER.filter(
    (key) => a.instanceConfig?.[key] === undefined || b.instanceConfig?.[key] === undefined,
  );
}
export interface RunVersions {
  datasetSha256: string;
  promptSha256: string;
  toolContractSha256?: string;
  instanceConfig?: Record<string, string>;
  trials?: number;
  withheld?: string[];
  models: Array<{ name: string; digest: string }>;
}

export function runDifferences(a: RunVersions, b: RunVersions): string[] {
  const differences: string[] = [];
  const same = (label: string, x: unknown, y: unknown) => {
    if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) {
      differences.push(`${label}: ${JSON.stringify(x ?? null)} vs ${JSON.stringify(y ?? null)}`);
    }
  };
  same("dataset", a.datasetSha256, b.datasetSha256);
  same("prompt", a.promptSha256, b.promptSha256);
  same("tool contract", a.toolContractSha256, b.toolContractSha256);
  same(
    "instance config",
    withoutUnknown(a.instanceConfig, b.instanceConfig),
    withoutUnknown(b.instanceConfig, a.instanceConfig),
  );
  same("trials", a.trials, b.trials);
  same("withheld evidence", [...(a.withheld ?? [])].sort(), [...(b.withheld ?? [])].sort());
  const digestsB = new Map(b.models.map((m) => [m.name, m.digest]));
  for (const model of a.models) {
    if (digestsB.has(model.name))
      same(`model ${model.name}`, model.digest, digestsB.get(model.name));
  }
  return differences;
}

/** A model's results compare across two runs only when nothing above differs and both ran it. */
export function comparableForModel(a: RunVersions, b: RunVersions, model: string): boolean {
  const inBoth = a.models.some((m) => m.name === model) && b.models.some((m) => m.name === model);
  return inBoth && runDifferences(a, b).length === 0;
}
