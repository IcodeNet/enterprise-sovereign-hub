/**
 * The shape check for a domain pack (`domains/<domain>/pack.json`), run when
 * the pack loads (E04 gap G4, docs/industrialisation/14-e04-policy-inventory.md).
 *
 * Before this check a pack was read as it stood: an intent the policy does
 * not know (the savings pack's old `goal`), a misspelt feature switch or a
 * misspelt key was silently ignored, so a mistake in a pack changed what an
 * installation did without anyone being told. Now a pack with a mistake does
 * not load, and the server refuses to start with a message naming the file
 * and the field.
 *
 * What is a mistake and what is an allowed extension:
 *
 * - Refused: an intent the core does not know, an intent listed twice, a
 *   fallback the pack does not list, a feature switch or a top-level key the
 *   core does not read, a malformed data read, records or writes in a pack
 *   whose intents do not include "record" or "write" (they would never be
 *   used), and a `domain` that is not the pack's folder name.
 * - Allowed: any key starting with "_" anywhere (a note for people, never
 *   read), and the domain's own names inside `records`, `writes` and
 *   `dataReads` (each domain names its own tools; their inner shape is checked
 *   where they are bound, platform/tool-bindings.ts). The wording sections
 *   (`defaults`, `floor`, `locale`, `profile`, `questions`) must be objects;
 *   their contents are checked by their own readers (`domainFloor`,
 *   `resolveLocale`, the profile and question loaders).
 * - The router a pack names must have an adapter; that is checked as the
 *   server starts (`packRouterErrors`), because the adapters live in the
 *   router service, which itself reads packs.
 */
import type { Intent } from "../agent/intent-classifier.js";

/**
 * Every intent the core knows. One key per intent, so the compiler refuses
 * this file when an intent is added to the Intent type and not here.
 */
const KNOWN_INTENT_SET: Record<Intent, true> = {
  about: true,
  advice: true,
  balance: true,
  coverage: true,
  products: true,
  faq: true,
  simulation: true,
  portfolio: true,
  record: true,
  write: true,
  unknown: true,
};

export const KNOWN_INTENTS = Object.keys(KNOWN_INTENT_SET) as Intent[];

/** The top-level keys the core reads from a pack (domain-pack.ts, DomainPack). */
const PACK_KEYS = [
  "domain",
  "intents",
  "fallbackIntent",
  "router",
  "features",
  "defaults",
  "questions",
  "profile",
  "records",
  "writes",
  "locale",
  "floor",
  "dataReads",
] as const;

/** The feature switches the core reads. */
const FEATURE_KEYS = ["goals", "suggestions", "builtinFaq"] as const;
const SUGGESTIONS = ["agent", "starters"] as const;
/** The same rule as a record or write tool's name (records.ts). */
const TOOL_NAME = /^[a-z][A-Za-z0-9]*$/;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNote(key: string): boolean {
  return key.startsWith("_");
}

function isKnownIntent(value: unknown): value is Intent {
  return typeof value === "string" && Object.hasOwn(KNOWN_INTENT_SET, value);
}

function unknownKeys(value: Json, known: readonly string[]): string[] {
  return Object.keys(value).filter((key) => !isNote(key) && !known.includes(key));
}

/** The names a section declares, without its notes. */
function names(section: unknown): string[] {
  return isObject(section) ? Object.keys(section).filter((key) => !isNote(key)) : [];
}

/**
 * Everything wrong with a pack's shape, each as "field: what is wrong";
 * empty when the pack is well formed. `folder` is the pack's folder name,
 * which its `domain` must match.
 *
 * `complete: false` checks only the fields a pack sets, not that the
 * required ones (intents, features.goals and .suggestions, defaults) are
 * there: the loader uses it, so a test may build a pack holding only the
 * part it reads; the server checks its own installation's pack in full as
 * it starts (`assertInstallationPack` in domain-pack.ts).
 */
export function packShapeErrors(
  raw: unknown,
  folder: string,
  { complete = true }: { complete?: boolean } = {},
): string[] {
  if (!isObject(raw)) return ["the file must hold one JSON object"];
  const errors: string[] = [];
  const known = KNOWN_INTENTS.join(", ");

  for (const key of unknownKeys(raw, PACK_KEYS)) {
    errors.push(
      `${key}: not a field a pack may set (known: ${PACK_KEYS.join(", ")}; a key starting with "_" is a note)`,
    );
  }

  if (raw.domain !== folder) {
    errors.push(`domain: must be "${folder}", the pack's folder name`);
  }

  const intents = raw.intents;
  if (!complete && intents === undefined) {
    // Partial: nothing to check.
  } else if (!Array.isArray(intents) || intents.length === 0) {
    errors.push("intents: must list the intents this domain allows");
  } else {
    const seen = new Set<unknown>();
    for (const intent of intents) {
      if (!isKnownIntent(intent)) {
        errors.push(`intents: ${JSON.stringify(intent)} is not a known intent (known: ${known})`);
      } else if (seen.has(intent)) {
        errors.push(`intents: "${intent}" is listed twice`);
      }
      seen.add(intent);
    }
  }
  const listed = Array.isArray(intents) ? intents : [];

  if (raw.fallbackIntent !== undefined && raw.fallbackIntent !== null) {
    if (!isKnownIntent(raw.fallbackIntent)) {
      errors.push(
        `fallbackIntent: ${JSON.stringify(raw.fallbackIntent)} is not a known intent (known: ${known}), or null`,
      );
    } else if (!Array.isArray(intents)) {
      errors.push(
        `fallbackIntent: "${raw.fallbackIntent}" is set, but the pack has no intents list to allow it; add intents, listing "${raw.fallbackIntent}"`,
      );
    } else if (!listed.includes(raw.fallbackIntent)) {
      errors.push(
        `fallbackIntent: "${raw.fallbackIntent}" must also be in intents; a question outside the pack must not go to an intent the domain does not allow`,
      );
    }
  }

  if (raw.router !== undefined && (typeof raw.router !== "string" || raw.router.trim() === "")) {
    errors.push("router: must name a router adapter, or be left out to use the domain's name");
  }

  const features = raw.features;
  if (!complete && features === undefined) {
    // Partial: nothing to check.
  } else if (!isObject(features)) {
    errors.push("features: must be set, with goals and suggestions");
  } else {
    for (const key of unknownKeys(features, FEATURE_KEYS)) {
      errors.push(
        `features.${key}: not a feature the core has (known: ${FEATURE_KEYS.join(", ")})`,
      );
    }
    if ((complete || features.goals !== undefined) && typeof features.goals !== "boolean") {
      errors.push("features.goals: must be true or false");
    }
    if (
      (complete || features.suggestions !== undefined) &&
      !SUGGESTIONS.includes(features.suggestions as (typeof SUGGESTIONS)[number])
    ) {
      errors.push(`features.suggestions: must be one of ${SUGGESTIONS.join(", ")}`);
    }
    if (features.builtinFaq !== undefined && typeof features.builtinFaq !== "boolean") {
      errors.push("features.builtinFaq: must be true or false, or left out");
    }
  }

  if ((complete || raw.defaults !== undefined) && !isObject(raw.defaults))
    errors.push("defaults: must be set, with the domain's wording");
  for (const key of ["questions", "profile", "locale", "floor"] as const) {
    if (raw[key] !== undefined && !isObject(raw[key])) errors.push(`${key}: must be an object`);
  }

  for (const [key, intent] of [
    ["records", "record"],
    ["writes", "write"],
  ] as const) {
    if (raw[key] === undefined) continue;
    if (!isObject(raw[key])) {
      errors.push(`${key}: must be an object of tools by name`);
    } else if (
      names(raw[key]).length > 0 &&
      (complete || intents !== undefined) &&
      !listed.includes(intent)
    ) {
      errors.push(
        `${key}: set, but intents does not list "${intent}", so they would never be used`,
      );
    }
  }

  const dataReads = raw.dataReads;
  if (dataReads !== undefined) {
    if (!isObject(dataReads)) {
      errors.push('dataReads: must be an object, {"reads": [...]}');
    } else {
      for (const key of unknownKeys(dataReads, ["reads"])) {
        errors.push(`dataReads.${key}: not a field (known: reads)`);
      }
      const reads = dataReads.reads;
      if (!Array.isArray(reads) || reads.length === 0) {
        errors.push("dataReads.reads: must list at least one read, or dataReads be left out");
      } else {
        const tools = new Set([...names(raw.records), ...names(raw.writes)]);
        const seen = new Set<unknown>();
        for (const read of reads) {
          if (typeof read !== "string" || !TOOL_NAME.test(read)) {
            errors.push(`dataReads.reads: ${JSON.stringify(read)} is not a tool name`);
          } else if (seen.has(read)) {
            errors.push(`dataReads.reads: "${read}" is listed twice`);
          } else if (tools.has(read)) {
            errors.push(`dataReads.reads: "${read}" is also a record tool or write`);
          }
          seen.add(read);
        }
      }
    }
  }

  return errors;
}

/** The pack's error message, naming the file and each field; the server does not start. */
export function packShapeMessage(file: string, errors: readonly string[]): string {
  return `${file} is not a valid domain pack, so the server will not start:\n${errors
    .map((error) => `  - ${error}`)
    .join("\n")}`;
}

/**
 * The router names an installation uses that have no adapter: the pack's
 * `router` and the platform instance's, each naming its file. Checked as the
 * server starts (server.ts), with the adapters the router service has.
 */
export function packRouterErrors(
  uses: ReadonlyArray<{ file: string; router: string | undefined }>,
  adapters: readonly string[],
): string[] {
  return uses
    .filter((use) => use.router !== undefined && !adapters.includes(use.router))
    .map(
      (use) => `${use.file}: router "${use.router}" has no adapter (known: ${adapters.join(", ")})`,
    );
}
