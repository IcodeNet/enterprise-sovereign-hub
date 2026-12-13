/**
 * Preflight checks on the environment, before any eval case runs (roadmap 5):
 * - Ollama and Langfuse are reachable (probed at no cost, as /ready does);
 *   not configured passes with a note, configured but unreachable fails.
 * - Config drift: a fingerprint of what shapes results (prompt versions, data
 *   version, reply-check version, classifier settings) is compared with the last accepted one, kept
 *   in git. A change fails the preflight, naming what changed, until it is
 *   accepted on purpose (EUNOMIA_ACCEPT_CONFIG_DRIFT=1), so a run is never
 *   silently compared with one made under different settings (roadmap 8).
 */
import { readFile, writeFile } from "node:fs/promises";
import { httpProbe } from "@eunomia/api/shared/dependency-probes.js";
import { turnVersions } from "@eunomia/api/trace/versions.js";

export interface PreflightCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export async function dependencyChecks(
  env: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): Promise<PreflightCheck[]> {
  const ollamaBase = (env.EUNOMIA_OLLAMA_BASE_URL ?? "").replace(/\/v1\/?$/, "");
  const langfuseHost = (env.LANGFUSE_HOST ?? "").replace(/\/+$/, "");
  const probes: Array<[string, string | null]> = [
    ["ollama-reachable", ollamaBase ? `${ollamaBase}/api/tags` : null],
    ["langfuse-reachable", langfuseHost ? `${langfuseHost}/api/public/health` : null],
  ];
  return Promise.all(
    probes.map(async ([name, url]) => {
      const result = await httpProbe(url, fetchImpl ? { fetchImpl } : {})();
      return {
        name,
        passed: result.status !== "degraded",
        detail:
          result.status === "not configured"
            ? "not configured (not needed for this run)"
            : result.status === "ok"
              ? "reachable"
              : `configured but ${result.detail ?? "unreachable"}`,
      };
    }),
  );
}

/** What shapes eval results; any change makes runs incomparable until accepted. */
export function configFingerprint(env: NodeJS.ProcessEnv): Record<string, string> {
  const versions = turnVersions(env);
  return {
    composePrompt: versions.composePrompt,
    classifyPrompt: versions.classifyPrompt,
    data: versions.data,
    // The reply checks' version (E05): a changed check can change a score.
    verifierSet: versions.verifierSet,
    primaryClassifier: env.EUNOMIA_PRIMARY_CLASSIFIER ?? "(default)",
    classifierMinConfidence: env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE ?? "(default)",
    ollamaModels: env.EUNOMIA_OLLAMA_MODELS ?? "(default)",
  };
}

export async function configDriftCheck(
  env: NodeJS.ProcessEnv,
  fingerprintPath: string,
): Promise<PreflightCheck> {
  const current = configFingerprint(env);
  let accepted: Record<string, string> | null = null;
  try {
    accepted = JSON.parse(await readFile(fingerprintPath, "utf8")) as Record<string, string>;
  } catch {
    accepted = null;
  }
  const changed = accepted
    ? Object.keys(current).filter((key) => accepted?.[key] !== current[key])
    : Object.keys(current);
  if (changed.length === 0) {
    return { name: "config-drift", passed: true, detail: "matches the accepted configuration" };
  }
  if (env.EUNOMIA_ACCEPT_CONFIG_DRIFT === "1") {
    await writeFile(fingerprintPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    return {
      name: "config-drift",
      passed: true,
      detail: `accepted on purpose: ${changed.join(", ")} (fingerprint updated)`,
    };
  }
  const detail = accepted
    ? `changed since the accepted configuration: ${changed
        .map((key) => `${key} ${accepted?.[key] ?? "(none)"} -> ${current[key]}`)
        .join("; ")}; accept with EUNOMIA_ACCEPT_CONFIG_DRIFT=1`
    : "no accepted configuration yet; record it with EUNOMIA_ACCEPT_CONFIG_DRIFT=1";
  return { name: "config-drift", passed: false, detail };
}
