/**
 * What a turn ran against (owner, 2026-11-06: "how do we know against which
 * context this row ran?"). Stored with every turn the server keeps, and
 * copied into every label and experiment run made from it, so a verdict
 * always says which model answered, which classifier routed, which prompt
 * and data versions were in force and which code was running. Two labels
 * given against different contexts are never mistaken for a disagreement
 * about the same answer.
 */
import { execFileSync } from "node:child_process";
import { turnVersions, type RecordedVersions } from "./versions.js";

export interface TurnContext {
  /** "online" only when a live model wrote the served reply; a fallback is "offline" with its reason. */
  mode: "offline" | "online";
  model: string | null;
  fallbackReason: string | null;
  /** The classifier that routed the turn ("rule", a model id, "rule+follow-up"). */
  classifier: string;
  /** turnVersions() when the turn ran; a turn stored before 13 December 2026 lacks verifierSet, one before 14 December 2026 lacks ruleSets. */
  versions: RecordedVersions;
  /** The code that ran: the git commit, when it can be read; null otherwise. */
  commit: string | null;
  installation: string;
  /** Where the FAQ step searched: the built-in passages or the installation's corpus. */
  faqSource: "builtin" | "corpus" | "none";
}

let commitRead = false;
let commit: string | null = null;

/** EUNOMIA_GIT_COMMIT when set (a deployment), else the checkout's own commit, read once. */
export function gitCommit(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.EUNOMIA_GIT_COMMIT?.trim()) return env.EUNOMIA_GIT_COMMIT.trim();
  if (!commitRead) {
    commitRead = true;
    try {
      commit =
        execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
          cwd: import.meta.dirname,
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 2_000,
        })
          .toString()
          .trim() || null;
    } catch {
      commit = null;
    }
  }
  return commit;
}

const git = (args: string[]) =>
  execFileSync("git", args, {
    cwd: import.meta.dirname,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 2_000,
  })
    .toString()
    .trim();

/**
 * The code a developer run played on (docs/scenario-player-loop.md, step 4):
 * the commit, and whether the checkout had changes not yet committed, read
 * when the run starts, so "run 2" is never credited to a commit that does
 * not hold the change. null where git cannot be read (a deployment).
 */
export function codeVersion(env: NodeJS.ProcessEnv = process.env): {
  commit: string | null;
  uncommitted: boolean | null;
} {
  if (env.EUNOMIA_GIT_COMMIT?.trim())
    return { commit: env.EUNOMIA_GIT_COMMIT.trim(), uncommitted: false };
  try {
    return {
      commit: git(["rev-parse", "--short=12", "HEAD"]) || null,
      uncommitted: git(["status", "--porcelain", "--untracked-files=no"]) !== "",
    };
  } catch {
    return { commit: null, uncommitted: null };
  }
}

export function turnContext(input: {
  modelMode:
    | { used: "offline" | "online"; model: string | null; fallbackReason: string | null }
    | undefined;
  classifier: string | undefined;
  installation: string;
  faqSource?: "builtin" | "corpus" | "none";
}): TurnContext {
  return {
    mode: input.modelMode?.used ?? "offline",
    model: input.modelMode?.used === "online" ? input.modelMode.model : null,
    fallbackReason: input.modelMode?.fallbackReason ?? null,
    classifier: input.classifier ?? "unknown",
    versions: turnVersions(),
    commit: gitCommit(),
    installation: input.installation,
    faqSource: input.faqSource ?? "builtin",
  };
}
