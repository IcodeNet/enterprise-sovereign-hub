/**
 * Where this server's installation lives and how its paths are shown: the
 * `clients/` folder installations are read from (EUNOMIA_CLIENTS_DIR), the
 * installation it runs as (EUNOMIA_INSTALLATION) and how the developer view
 * shows a file path. Core Eunomia code, used by the domain packs, the routes
 * and the developer tools alike. Moved here from `dev/labels.ts` (Scenario
 * Player code) for issue #209, so the core no longer imports the player to
 * find its own installation.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";

/** The repo's own `clients/` folder: the default when EUNOMIA_CLIENTS_DIR is not set. */
export const REPO_CLIENTS_DIR = resolve(import.meta.dirname, "../../../../clients");

/**
 * Where the installation folders are read from (`<dir>/<installation>/instance.json`
 * and the rest): EUNOMIA_CLIENTS_DIR when set (a relative path is taken from
 * the working directory), else the repo's `clients/` folder. Read once, when
 * the API starts; unset, nothing changes. Tests use it to boot an
 * installation built in a temporary folder (E01, the third-fixture test).
 */
export function clientsDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.EUNOMIA_CLIENTS_DIR?.trim();
  return chosen ? resolve(chosen) : REPO_CLIENTS_DIR;
}

/** The `clients/` folder this process reads installations from (see clientsDirFromEnv). */
export const CLIENTS_DIR = clientsDirFromEnv();

/** The repository's `eunomia/` folder, which holds `clients/` and `domains/`. */
const REPO_ROOT = resolve(REPO_CLIENTS_DIR, "..");

/** How a path inside the folder set by EUNOMIA_CLIENTS_DIR is labelled. */
export const CLIENTS_DIR_LABEL = "$EUNOMIA_CLIENTS_DIR";

/** `path` from `base`, or null when it is not inside `base`. */
function inside(base: string, path: string): string | null {
  const rel = relative(base, path);
  return rel.split(sep)[0] === ".." || isAbsolute(rel) ? null : rel;
}

/**
 * How the developer view shows a file or folder path (issue #73 item 3).
 * EUNOMIA_CLIENTS_DIR unset: from `unsetBase`, exactly as before the setting
 * existed ("clients/brookfield/theme.json"). Set: a path in the configured
 * folder is shown from it, named by the setting
 * ("$EUNOMIA_CLIENTS_DIR/brookfield/theme.json"); a path in the repository
 * from the repository ("domains/savings/customers.json"); anything else in
 * full. With the setting on, a path is never shown as "../…".
 */
export function shownPath(
  path: string,
  unsetBase: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!env.EUNOMIA_CLIENTS_DIR?.trim()) return relative(unsetBase, path);
  const fromClients = inside(clientsDirFromEnv(env), path);
  if (fromClients !== null) {
    return fromClients
      ? `${CLIENTS_DIR_LABEL}/${fromClients.split(sep).join("/")}`
      : CLIENTS_DIR_LABEL;
  }
  const fromRepo = inside(REPO_ROOT, path);
  return fromRepo ? fromRepo.split(sep).join("/") : resolve(path);
}

/** The installation this server runs as; Eunomia's own until domain packs choose one (roadmap 15). */
export function installationId(env: NodeJS.ProcessEnv = process.env): string {
  return env.EUNOMIA_INSTALLATION?.trim() || "eunomia";
}
