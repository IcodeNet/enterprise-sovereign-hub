/**
 * Eunomia was called Jeves until November 2026, and its environment
 * variables were renamed from JEVES_* to EUNOMIA_* at the same time.
 *
 * Nothing reads the old names any more, so a variable left with the old
 * prefix would be ignored without a word. For settings such as
 * EUNOMIA_ALLOWED_ORIGINS or EUNOMIA_CHANNEL_SECRET that silently changes
 * behaviour, so startup stops instead and names every old variable it found.
 */
const LEGACY_PREFIX = /^(NEXT_PUBLIC_)?JEVES_/;

export function findLegacyEnvKeys(env) {
  return Object.keys(env)
    .filter((key) => LEGACY_PREFIX.test(key))
    .sort();
}

export function assertNoLegacyEnv(env = process.env) {
  const keys = findLegacyEnvKeys(env);
  if (keys.length === 0) {
    return;
  }

  throw new Error(
    [
      `Eunomia was renamed from Jeves. These environment variables still use the old JEVES_ prefix: ${keys.join(", ")}.`,
      "Rename each one to EUNOMIA_ (NEXT_PUBLIC_JEVES_ becomes NEXT_PUBLIC_EUNOMIA_).",
      "To update your .env files, run this from eunomia/: node scripts/migrate-env-names.mjs",
      "Variables exported in your shell profile or CI settings need renaming by hand.",
    ].join("\n"),
  );
}
