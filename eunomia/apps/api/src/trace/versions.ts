/**
 * What produced a turn, recorded on every trace (roadmap 11): the fixed
 * prompt text of the composer and the classifier (short fingerprints, so a
 * reworded prompt shows as a new version), the data set's version and the
 * release. Any answer can then be traced to exactly what made it.
 */
import { MOCK_DATA_VERSION } from "@eunomia/tools";
import { installationRouter, routerPromptVersion } from "../agent/intent-router.js";
import { COMPOSE_PROMPT_VERSION } from "../agent/online-composer.js";

export interface TurnVersions {
  composePrompt: string;
  classifyPrompt: string;
  data: string;
  /** EUNOMIA_RELEASE (e.g. the git commit a deployment was built from); "dev" when unset. */
  release: string;
}

export function turnVersions(env: NodeJS.ProcessEnv = process.env): TurnVersions {
  return {
    composePrompt: COMPOSE_PROMPT_VERSION,
    // The installation's own classifier prompt (fix 5): a council's is not the savings one.
    classifyPrompt: routerPromptVersion(installationRouter(env)),
    data: MOCK_DATA_VERSION,
    release: env.EUNOMIA_RELEASE?.trim() || "dev",
  };
}
