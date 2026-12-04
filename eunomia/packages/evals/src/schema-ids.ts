/**
 * Saved eval records carry a schema id such as "eval-run-log/v7". Before the
 * November 2026 rename these ids started with "jeves-" (the agent's old name).
 * New records use the neutral ids, so a product rename never changes a file
 * format again. Readers and comparisons go through these helpers, so records
 * and baselines written before the rename still count as the same schema.
 */
const LEGACY_PREFIX = "jeves-";

export function withoutLegacyPrefix(id: string): string {
  return id.startsWith(LEGACY_PREFIX) ? id.slice(LEGACY_PREFIX.length) : id;
}

export function isSchemaId(value: unknown, expected: string): boolean {
  return typeof value === "string" && withoutLegacyPrefix(value) === expected;
}

/** True when two version labels name the same version, old prefix or not. */
export function sameVersionLabel(left: string, right: string): boolean {
  return withoutLegacyPrefix(left) === withoutLegacyPrefix(right);
}
