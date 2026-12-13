/**
 * What produced a turn, recorded on every trace (roadmap 11): the fixed
 * prompt text of the composer and the classifier (short fingerprints, so a
 * reworded prompt shows as a new version), the data set's version, the
 * version of the reply checks (E05) and the release. Any answer can then be
 * traced to exactly what made it.
 */
import { MOCK_DATA_VERSION } from "@eunomia/tools";
import { installationRouter, routerPromptVersion } from "../agent/intent-router.js";
import { COMPOSE_PROMPT_VERSION } from "../agent/online-composer.js";
import { VERIFIER_SET_VERSION } from "../verify/verifier-set.js";

export interface TurnVersions {
  composePrompt: string;
  classifyPrompt: string;
  data: string;
  /**
   * VERIFIER_SET_VERSION (verify/verifier-set.ts): the version of the checks
   * run on a reply against its evidence before it is served, and in the evals.
   */
  verifierSet: string;
  /** EUNOMIA_RELEASE (e.g. the git commit a deployment was built from); "dev" when unset. */
  release: string;
}

export function turnVersions(env: NodeJS.ProcessEnv = process.env): TurnVersions {
  return {
    composePrompt: COMPOSE_PROMPT_VERSION,
    // The installation's own classifier prompt (fix 5): a council's is not the savings one.
    classifyPrompt: routerPromptVersion(installationRouter(env)),
    data: MOCK_DATA_VERSION,
    verifierSet: VERIFIER_SET_VERSION,
    release: env.EUNOMIA_RELEASE?.trim() || "dev",
  };
}

/**
 * Versions added to the record after runs were already being saved, so an
 * older saved run or record may lack them. Missing means "not recorded"
 * (unknown), never a difference: comparing an old run with a new one names
 * the version as unknown instead of failing the comparison over it.
 * verifierSet was added on 13 December 2026 (E05).
 */
export const VERSIONS_ADDED_LATER = ["verifierSet"] as const;

/** A run's versions as saved: one saved before a version was added lacks that field. */
export type RecordedVersions = Omit<TurnVersions, (typeof VERSIONS_ADDED_LATER)[number]> &
  Partial<Pick<TurnVersions, (typeof VERSIONS_ADDED_LATER)[number]>>;
