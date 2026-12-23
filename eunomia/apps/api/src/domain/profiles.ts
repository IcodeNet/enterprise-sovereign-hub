/**
 * Test profiles for the picker (owner, 2026-11-08: a council needs the
 * resident's address and which council it falls under, not balances). The
 * domain pack says which file holds them and how they are shown; the rows
 * live in `clients/<id>/<file>`, or `domains/<domain>/<file>` for a platform
 * with none of its own. The core holds no field of any domain.
 *
 * A part such as `{"text": "Band {councilTaxBand}", "when": "inArea"}` fills
 * {field} from the person's row, then the instance's placeholders, and shows
 * only if the named field is true ("unless": false). Checked before use: a
 * malformed file, or a part naming a value that does not exist, means no
 * profiles and the error in the developer view's installation panel, never
 * a half-filled line. Read on each request, like the theme.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLIENTS_DIR, installationId, shownPath } from "../shared/installation-paths.js";
import {
  domainPack,
  DOMAINS_DIR,
  installationPlaceholders,
  installationSettings,
} from "./domain-pack.js";

export interface ProfilePart {
  text: string;
  when?: string;
  unless?: string;
}

export interface ProfileSpec {
  file: string;
  /** "Customer profile", "Resident profile". */
  label: string;
  /** The picker's line for a person, joined with " · ". */
  line: ProfilePart[];
  /** The sentence under the picker. */
  detail: ProfilePart[];
  /** The welcome for this person; none: the domain's own welcome. */
  welcome?: ProfilePart[];
  /**
   * The fixed reply for someone this installation cannot serve, such as a
   * resident of another council. Words only when one of its parts applies
   * to the person; for everyone else, the turn runs as normal.
   */
  outOfScopeReply?: ProfilePart[];
}

export interface ProfileView {
  customerId: string;
  name: string;
  firstName: string;
  line: string;
  detail: string;
  welcome: string | null;
  outOfScope: string | null;
}

export interface InstallationProfiles {
  /** The file the rows came from, from the repository root; null when there is none. */
  file: string | null;
  passed: boolean;
  errors: string[];
  label: string;
  people: ProfileView[];
}

type Row = Record<string, string | boolean>;

/** The row's own parts that apply to it, filled in; errors name what could not be filled. */
function render(
  parts: ProfilePart[],
  row: Row,
  placeholders: Record<string, string>,
  errors: string[],
): string[] {
  return parts
    .filter((part) => (part.when ? row[part.when] === true : true))
    .filter((part) => (part.unless ? row[part.unless] === false : true))
    .map((part) =>
      part.text.replace(/\{(\w+)\}/g, (_match, field: string) => {
        const value = row[field] ?? placeholders[field];
        if (typeof value === "string") return value;
        errors.push(`${String(row.customerId)}: "${field}" has no value for "${part.text}"`);
        return "";
      }),
    );
}

function readRows(path: string): unknown[] | null {
  try {
    const people = (JSON.parse(readFileSync(path, "utf8")) as { people?: unknown }).people;
    return Array.isArray(people) ? people : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return [];
  }
}

function rowProblem(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return "a row is not an object";
  const values = row as Record<string, unknown>;
  const id = String(values.customerId);
  for (const key of ["customerId", "name", "firstName"]) {
    if (typeof values[key] !== "string" || values[key] === "") return `${id}: ${key} is missing`;
  }
  const flat = Object.values(values).every(
    (value) => typeof value === "string" || typeof value === "boolean",
  );
  return flat ? null : `${id}: every value must be text or true/false`;
}

export function installationProfiles(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): InstallationProfiles {
  const { domain } = installationSettings(env, clientsDir);
  const spec = domainPack(domain, domainsDir).profile;
  const empty = { label: spec?.label ?? "Profile", people: [] };
  if (!spec) return { file: null, passed: true, errors: [], ...empty };

  const root = resolve(clientsDir, "..");
  const candidates = [
    join(clientsDir, installationId(env), spec.file),
    join(domainsDir, domain, spec.file),
  ];
  let rows: unknown[] | null = null;
  let path = candidates[0]!;
  for (const candidate of candidates) {
    rows = readRows(candidate);
    path = candidate;
    if (rows !== null) break;
  }
  if (rows === null) return { file: null, passed: true, errors: [], ...empty };
  const file = shownPath(path, root, env);
  if (rows.length === 0) {
    return { file, passed: false, errors: [`${file} has no "people" list`], ...empty };
  }

  const errors = rows.flatMap((row) => rowProblem(row) ?? []);
  const seen = new Set<string>();
  for (const row of rows as Row[]) {
    if (seen.has(String(row.customerId))) errors.push(`${String(row.customerId)}: listed twice`);
    seen.add(String(row.customerId));
  }
  if (errors.length > 0) return { file, passed: false, errors, ...empty };

  const placeholders = installationPlaceholders(env, clientsDir);
  const people = (rows as Row[]).map((row) => {
    const part = (parts: ProfilePart[] | undefined) =>
      render(parts ?? [], row, placeholders, errors);
    const welcome = part(spec.welcome).join(" ");
    const outOfScope = part(spec.outOfScopeReply).join(" ");
    return {
      customerId: row.customerId as string,
      name: row.name as string,
      firstName: row.firstName as string,
      line: part(spec.line).join(" · "),
      detail: part(spec.detail).join(" "),
      welcome: welcome || null,
      outOfScope: outOfScope || null,
    };
  });
  if (errors.length > 0) return { file, passed: false, errors, ...empty };
  return { file, passed: true, errors: [], label: spec.label, people };
}

/**
 * The fixed reply for this person, or null to run the turn as normal. Looked
 * up by the customer id in their sign-in, never from what they type, so
 * saying "I live in Brookfield" changes nothing. No usable profile file: null.
 */
export function outOfScopeReply(
  customerId: string,
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): string | null {
  const { domain } = installationSettings(env, clientsDir);
  if (!domainPack(domain, domainsDir).profile?.outOfScopeReply) return null;
  const { people } = installationProfiles(env, clientsDir, domainsDir);
  return people.find((person) => person.customerId === customerId)?.outOfScope ?? null;
}
