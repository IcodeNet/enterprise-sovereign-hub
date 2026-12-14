/**
 * The version of the reply checks as a set (E05, issue #6): the grounding
 * grader (grounding.ts), the three checks run on every model-written reply
 * before it is served (live-grounding.ts) and the answer-completeness check
 * (answer-completeness.ts).
 *
 * Bump it in the same change as anything that can alter a verdict of any of
 * those checks: a pattern, a category, the order the checks run in, a check
 * added to or removed from LIVE_REPLY_VERIFIERS, or the evidence a check is
 * given. Then regenerate the baseline report (`pnpm --filter @eunomia/api
 * verifier:baseline`) so the committed report shows the new version and every
 * verdict that moved. A change to comments or tests alone does not need a bump.
 *
 * The version is recorded on every trace and experiment run (trace/versions.ts,
 * as verifierSet) and in the eval config fingerprint, so a bump also means
 * accepting the new fingerprint (EUNOMIA_ACCEPT_CONFIG_DRIFT=1 pnpm
 * eval:preflight) and regenerating the gate manifest (pnpm eval:manifest).
 *
 * History: "1" (13 December 2026) is the set as it stood when the E05
 * baseline was first taken (docs/industrialisation/15-e05-verifier-baseline.md).
 */
export const VERIFIER_SET_VERSION = "1";

/** The checks this version covers, by the id each one reports in its verdicts. */
export const VERIFIER_SET_IDS = [
  // The grader the eval suites call directly (gradeGrounding); it has no verdict id of its own.
  "grounding-grader",
  "grounding-figures",
  "joint-split-explained",
  "claims-supported",
  "answer-completeness",
] as const;

export type VerifierSetId = (typeof VERIFIER_SET_IDS)[number];
