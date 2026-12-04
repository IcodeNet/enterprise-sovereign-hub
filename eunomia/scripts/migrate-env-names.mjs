/**
 * One-off helper for the Jeves -> Eunomia rename: rewrites JEVES_* variable
 * names to EUNOMIA_* in local .env files, which git does not track and so
 * the rename commit could not change.
 *
 * Usage, from eunomia/:
 *   node scripts/migrate-env-names.mjs            update the default files
 *   node scripts/migrate-env-names.mjs --dry-run  only report what would change
 *   node scripts/migrate-env-names.mjs path/.env  update the files named
 *
 * Each changed file is first copied to <file>.pre-eunomia.bak (never
 * overwritten), so the old version can be restored by hand.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_FILES = [
  ".env",
  ".env.local",
  "apps/api/.env",
  "apps/api/.env.local",
  "apps/web/.env",
  "apps/web/.env.local",
  "packages/evals/.env",
];

/**
 * Renames variable names at the start of a line, commented-out settings
 * (`# JEVES_X=...`, so uncommenting one later does not trip the startup
 * check) and `$JEVES_` / `${JEVES_` references. Prose comments stay as written.
 */
export function migrateEnvText(text) {
  let count = 0;
  const migrated = text
    .replace(
      /^(\s*(?:#\s*)?(?:export\s+)?)(NEXT_PUBLIC_)?JEVES_(?=[A-Z0-9_]*=)/gm,
      (_match, lead, publicPrefix = "") => {
        count += 1;
        return `${lead}${publicPrefix}EUNOMIA_`;
      },
    )
    .replace(/(\$\{?)(NEXT_PUBLIC_)?JEVES_/g, (_match, dollar, publicPrefix = "") => {
      count += 1;
      return `${dollar}${publicPrefix}EUNOMIA_`;
    });
  return { text: migrated, count };
}

function main(argv) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dryRun = argv.includes("--dry-run");
  const named = argv.filter((arg) => arg !== "--dry-run");
  const files = named.length > 0 ? named : DEFAULT_FILES.map((file) => join(root, file));

  let changedFiles = 0;
  for (const file of files) {
    if (!existsSync(file)) {
      continue;
    }
    const { text, count } = migrateEnvText(readFileSync(file, "utf8"));
    const shown = relative(process.cwd(), file) || file;
    if (count === 0) {
      console.log(`${shown}: nothing to rename`);
      continue;
    }
    changedFiles += 1;
    if (dryRun) {
      console.log(`${shown}: would rename ${count} name(s)`);
      continue;
    }
    const backup = `${file}.pre-eunomia.bak`;
    if (!existsSync(backup)) {
      copyFileSync(file, backup);
    }
    writeFileSync(file, text);
    console.log(`${shown}: renamed ${count} name(s); backup at ${relative(process.cwd(), backup)}`);
  }

  if (changedFiles === 0) {
    console.log("No JEVES_ names found in any .env file.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
