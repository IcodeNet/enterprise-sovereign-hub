/**
 * A short fingerprint for each rule-set table (E04, issue #5; doc 14,
 * section 5, item 2): R1, R2, R3, R5, R7 and R8 of
 * docs/industrialisation/14-e04-policy-inventory.md.
 *
 * A fingerprint is the first 12 characters of a SHA-256 hash (a fixed-length
 * summary of some text: the same text always gives the same summary, and any
 * change to the text gives a different one) of a rule set's table. So two
 * turns or two runs with the same fingerprint for R1 were decided by the same
 * R1 rules, and any edit to a rule set shows as a new value for that rule set
 * only. That is what lets a past decision be checked later against the rules
 * that made it.
 *
 * The tables are not copied here: they are the Policy Studio's own answer
 * (policyStudioView, policy/policy-studio-view.ts), which reads the code's tables at
 * the moment it is asked and carries these fingerprints in its answer
 * (`ruleSetFingerprints`). Each turn's recorded versions take them from the
 * same answer (turnVersions, trace/versions.ts).
 *
 * Two things the Studio shows are left out on purpose, because they are not
 * the rules but where or how the server is running:
 * - R8's list of public API routes and their scopes is read from the running
 *   server's own route table, and is empty where the public API is not served
 *   (no database for keys), so including it would give the same rules two
 *   fingerprints. Which scope each route asks for is pinned by
 *   routes/dev-policy.test.ts instead.
 * - R8's `limitFrom` (whether the limit came from a setting or the default)
 *   says why the limit has its value, not what it is; the limit itself is in.
 * R4 (sign-in), R6 (approvals) and R9 (the developer-tools switch) are not
 * fingerprinted: R4 and R6 are not tables, and R9 is a setting of the
 * deployment, not a rule set.
 */
import { createHash } from "node:crypto";
// A type import only: the Studio calls ruleSetFingerprints, so a value import back would be a cycle.
import type { PolicyStudioView } from "./policy-studio-view.js";

/** The rule sets that have a fingerprint, as doc 14 numbers them. */
export const FINGERPRINTED_RULE_SETS = ["R1", "R2", "R3", "R5", "R7", "R8"] as const;
export type FingerprintedRuleSet = (typeof FINGERPRINTED_RULE_SETS)[number];

export type RuleSetFingerprints = Record<FingerprintedRuleSet, string>;

/** The Studio's answer without the fingerprints it carries, which are made from it. */
export type RuleSetTables = Omit<PolicyStudioView, "ruleSetFingerprints">;

/**
 * JSON with every object's keys in sorted order, so the same table always
 * gives the same text however its object was built. Arrays keep their order:
 * the order of rules can matter, so reordering them is a change.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const fingerprint = (table: unknown) =>
  createHash("sha256").update(canonical(table)).digest("hex").slice(0, 12);

/** Each rule set's fingerprint, from the Studio's tables (see the file comment for what is left out). */
export function ruleSetFingerprints(tables: RuleSetTables): RuleSetFingerprints {
  const { limitPerMinute, scopes } = tables.r8PlatformKeys;
  return {
    R1: fingerprint(tables.r1IntentPolicy),
    R2: fingerprint(tables.r2ToolAuthority),
    R3: fingerprint(tables.r3Roles),
    R5: fingerprint(tables.r5DomainPack),
    R7: fingerprint(tables.r7CardTimeLimits),
    R8: fingerprint({ scopes, limitPerMinute }),
  };
}

/**
 * The fingerprints as one line for a turn's recorded versions, e.g.
 * "R1 1a2b3c4d5e6f, R2 ...". One text value, so the run comparison
 * (versionDifferences, dev/experiments.ts) shows a changed rule set by name.
 */
export function ruleSetsVersion(fingerprints: RuleSetFingerprints): string {
  return FINGERPRINTED_RULE_SETS.map((id) => `${id} ${fingerprints[id]}`).join(", ");
}
