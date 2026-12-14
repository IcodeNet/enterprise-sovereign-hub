/**
 * What produced a turn, recorded on every trace (roadmap 11): the fixed
 * prompt text of the composer and the classifier (short fingerprints, so a
 * reworded prompt shows as a new version), the data set's version, the
 * version of the reply checks (E05), a fingerprint of each policy rule set
 * (E04) and the release. Any answer can then be traced to exactly what made it.
 */
import { MOCK_DATA_VERSION } from "@eunomia/tools";
import { installationRouter, routerPromptVersion } from "../agent/intent-router.js";
import { COMPOSE_PROMPT_VERSION } from "../agent/online-composer.js";
import { VERIFIER_SET_VERSION } from "../verify/verifier-set.js";
import { ruleSetsVersion } from "../policy/rule-set-versions.js";
import { policyStudioView } from "../policy/policy-studio-view.js";

export interface TurnVersions {
  composePrompt: string;
  classifyPrompt: string;
  data: string;
  /**
   * VERIFIER_SET_VERSION (verify/verifier-set.ts): the version of the checks
   * run on a reply against its evidence before it is served, and in the evals.
   */
  verifierSet: string;
  /**
   * A short fingerprint of each policy rule set's table, in one line, e.g.
   * "R1 1a2b3c4d5e6f, R2 ...": R1 (intent policy), R2 (tool authority), R3
   * (roles), R5 (the domain pack), R7 (confirmation-card time limits) and R8
   * (platform-key scopes and limit), numbered as in
   * docs/industrialisation/14-e04-policy-inventory.md. Any edit to a rule set
   * changes its fingerprint, so a past decision can be checked against the
   * rules that made it (policy/rule-set-versions.ts).
   */
  ruleSets: string;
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
    // The same tables the Policy Studio shows, for this installation's domain.
    ruleSets: ruleSetsVersion(policyStudioView({ env }).ruleSetFingerprints),
    release: env.EUNOMIA_RELEASE?.trim() || "dev",
  };
}

/**
 * Versions added to the record after runs were already being saved, so an
 * older saved run or record may lack them. Missing means "not recorded"
 * (unknown), never a difference: comparing an old run with a new one names
 * the version as unknown instead of failing the comparison over it.
 * verifierSet was added on 13 December 2026 (E05). This list is also read by
 * the evaluation runs' comparison (packages/evals/src/run-comparability.ts),
 * whose saved settings carry verifierSet but not the rule-set fingerprints.
 */
export const VERSIONS_ADDED_LATER = ["verifierSet"] as const;

/**
 * The same rule for a turn's and an experiment run's recorded versions,
 * which carry one more later addition: ruleSets, added on 14 December 2026
 * (E04). It is kept off VERSIONS_ADDED_LATER because the evaluation runs'
 * saved settings never hold it, so there it would read as "not recorded" on
 * every run; adding it there is a change to the evaluation gate's records,
 * left for the owner's review (doc 14, section 5, item 2).
 */
export const TURN_VERSIONS_ADDED_LATER = [...VERSIONS_ADDED_LATER, "ruleSets"] as const;

/** A run's versions as saved: one saved before a version was added lacks that field. */
export type RecordedVersions = Omit<TurnVersions, (typeof TURN_VERSIONS_ADDED_LATER)[number]> &
  Partial<Pick<TurnVersions, (typeof TURN_VERSIONS_ADDED_LATER)[number]>>;
