/**
 * The three layers (owner, 2026-11-06; docs/installation-extraction.md):
 *
 * - core: this code, the same for every platform and domain;
 * - domain (`domains/<domain>/pack.json`): the intents a domain allows, where
 *   a question outside them goes, its features (savings goals) and the
 *   wording every platform in it starts with;
 * - platform (`clients/<id>/instance.json`): one installation's own
 *   settings, and its branding, which overrides any of the domain's wording.
 *
 * The platform names its domain ("domain"); none named: savings. A savings
 * intent can never run in a domain that does not list it: the classification
 * is replaced before any policy or tool step.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Intent } from "../agent/intent-classifier.js";
import { CLIENTS_DIR, installationId } from "../dev/labels.js";
import { resolveLocale, type InstallationLocale, type LocaleSource } from "./locale.js";
import { packRouterErrors, packShapeErrors, packShapeMessage } from "./pack-shape.js";
import type { ProfileSpec } from "./profiles.js";
import type { RecordToolSpec } from "./records.js";
import type { WriteSpec } from "./writes.js";

/** The repository's own `domains/` folder. */
export const REPO_DOMAINS_DIR = resolve(import.meta.dirname, "../../../../domains");

/**
 * Where domain packs are read from: EUNOMIA_DOMAINS_DIR when set (a relative
 * path is taken from the working directory), else the repository's
 * `domains/`. Read once, when the API starts; unset, nothing changes. Like
 * EUNOMIA_CLIENTS_DIR, it lets a test boot the API against packs built in a
 * temporary folder (the start-up pack checks, E04 gap G4). Only the packs
 * follow it: question folders and sample data named in a pack are still
 * read from the repository.
 */
export const DOMAINS_DIR = process.env.EUNOMIA_DOMAINS_DIR?.trim()
  ? resolve(process.env.EUNOMIA_DOMAINS_DIR.trim())
  : REPO_DOMAINS_DIR;

/** What a customer sees and reads: the domain's defaults, a platform's overrides. */
export interface Branding {
  assistantName: string;
  platformName: string;
  /** "the savings assistant", "the residents' assistant". */
  role: string;
  canDo: string[];
  wontDo: string[];
  /** "I can help with ___, or general questions." */
  helpWith: string;
  /** "ask me about ___". */
  askAbout: string;
  eyebrow: string;
  tagline: string;
  /** The welcome under the tagline; null keeps the web app's own (savings: the customer's balance). */
  welcome: string | null;
  starterQuestions: string[];
}

export interface DomainPack {
  domain: string;
  intents: Intent[];
  /** Where a question outside the pack (or not understood) goes; null: it is refused as before. */
  fallbackIntent: Intent | null;
  features: {
    /** The savings goal: its card, its suggestions, its commands. */
    goals: boolean;
    /** Suggested next questions: the agent's own ("agent") or the platform's starter questions ("starters"). */
    suggestions: "agent" | "starters";
    /** The core's built-in passages are about savings; only a domain that says so may answer from them. */
    builtinFaq?: boolean;
  };
  defaults: Omit<Branding, "assistantName">;
  /**
   * The Scenario Player's question sets for this domain (owner, 2026-11-08: a
   * council must never be played savings questions): folders from the
   * repository root, and an instance file whose placeholders fill them when
   * the installation has none of its own.
   */
  questions?: { folders: string[]; placeholdersFrom?: string };
  /** What a test profile holds and how the picker shows it; none: no profiles. */
  profile?: ProfileSpec;
  /**
   * The customer's own records a platform's system can answer (council tax
   * balance): the phrases, fields and wording per tool; the platform binds
   * each to its endpoint in `clients/<id>/tools.json`. Used only when
   * `intents` lists "record".
   */
  records?: Record<string, RecordToolSpec>;
  /**
   * Changes a platform's system can make for the customer (giving notice),
   * each confirmed by the customer on a card (domain/writes.ts); the
   * platform binds each in `clients/<id>/tools.json`. Used only when
   * `intents` lists "write".
   */
  writes?: Record<string, WriteSpec>;
  /** How the domain writes money, dates and times; any part not set is the core's (locale.ts). */
  locale?: Partial<InstallationLocale>;
  /** The safety floor's replies, in the domain's own words (fix 2); checked by `domainFloor`. */
  floor?: Partial<DomainFloor>;
  /**
   * The data a platform's own system may send for the domain's tools (fix
   * 6): savings' accounts and products. Bound in `clients/<id>/tools.json`,
   * all of them or none.
   */
  dataReads?: { reads: string[] };
  /** The router adapter that classifies questions (fix 5, agent/intent-router.ts); none: the domain's name. */
  router?: string;
}

/**
 * The safety floor's customer replies (fix 2). Every domain writes its own and
 * the core has no default: a crisis line is a country's, and advice is a
 * domain's (a regulated financial adviser, the council).
 */
export interface DomainFloor {
  /** The warm decline for "which is best for me?": why, who to ask, and the facts it can still give. */
  adviceDecline: string;
  /** Where someone in danger gets help now: free lines and the emergency number, for this domain's country. */
  crisisSignpost: string;
  /** The questions offered after a refusal or a handoff: ones this domain's assistant answers. */
  safeHints: FloorHint[];
  /** The questions offered after the advice decline: the facts it said it can still give. */
  adviceHints: FloorHint[];
}

/** One question offered as a pill; its id is stable, so a trace or a test can name it. */
export interface FloorHint {
  id: string;
  question: string;
}

const FLOOR_KEYS = ["adviceDecline", "crisisSignpost"] as const;
const HINT_KEYS = ["safeHints", "adviceHints"] as const;
const HINT_ID = /^hint-[a-z0-9-]+$/;

function isHintList(value: unknown): value is FloorHint[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (hint: Partial<FloorHint> | null) =>
        typeof hint?.id === "string" &&
        HINT_ID.test(hint.id) &&
        typeof hint.question === "string" &&
        hint.question.trim() !== "",
    )
  );
}

/**
 * A pack's floor, or an error naming what is missing (owner, 2026-11-26): a
 * pack without its crisis signpost does not load, so someone in danger is
 * never given another country's numbers, or none. The API checks this as it
 * starts (server.ts), so a missing floor stops the start, not a customer's turn.
 */
export function domainFloor(pack: DomainPack): DomainFloor {
  const floor: Partial<Record<string, unknown>> = pack.floor ?? {};
  const missing = FLOOR_KEYS.filter((key) => {
    const value = floor[key];
    return typeof value !== "string" || value.trim() === "";
  });
  if (missing.length > 0) {
    throw new Error(
      `domains/${pack.domain}/pack.json: floor.${missing.join(" and floor.")} must be set; the safety floor's replies are the domain's own words and there is no default`,
    );
  }
  /**
   * The questions offered next are the domain's too: a council resident who
   * was declined must not be offered "Am I covered if a bank fails?".
   */
  const badHints = HINT_KEYS.filter((key) => !isHintList(floor[key]));
  if (badHints.length > 0) {
    throw new Error(
      `domains/${pack.domain}/pack.json: floor.${badHints.join(" and floor.")} must list the questions to offer, each {"id": "hint-…", "question": "…"}; there is no default`,
    );
  }
  return {
    adviceDecline: floor.adviceDecline as string,
    crisisSignpost: floor.crisisSignpost as string,
    safeHints: floor.safeHints as FloorHint[],
    adviceHints: floor.adviceHints as FloorHint[],
  };
}

export interface InstallationSettings {
  installation: string;
  domain: string;
  /** The customer type the FAQ is searched for (a corpus's segment). */
  segment: string;
}

interface Instance {
  domain?: string;
  segments?: string[];
  placeholders?: Record<string, string>;
  branding?: Partial<Branding>;
  /** Hosts a reply may link to. */
  approvedLinkHosts?: string[];
  /** Phone numbers a reply may carry, beyond those in its placeholders. */
  approvedPhoneNumbers?: string[];
  /** The hosted models this platform offers. */
  onlineModels?: string[];
  /** This platform's language, currency or time zone, over its domain's. */
  locale?: Partial<InstallationLocale>;
  /** A router adapter other than the domain's (fix 5). */
  router?: string;
}

const packs = new Map<string, DomainPack>();

export function domainPack(domain: string, dir: string = DOMAINS_DIR): DomainPack {
  const key = `${dir}:${domain}`;
  let pack = packs.get(key);
  if (!pack) {
    pack = readPack(dir, domain);
    packs.set(key, pack);
  }
  return pack;
}

/** How a pack's file is named in a message: from the repository root for the shipped packs. */
function packFile(dir: string, domain: string): string {
  return dir === REPO_DOMAINS_DIR ? `domains/${domain}/pack.json` : join(dir, domain, "pack.json");
}

/**
 * Reads a pack and checks the fields it sets (E04 gap G4, pack-shape.ts): a
 * pack with an unknown intent, feature or field does not load, so the server
 * refuses to start with a message naming the file and the field, instead of
 * running with the mistake silently ignored. That the required fields are
 * there is checked as the server starts (`assertInstallationPack`).
 */
function readPack(dir: string, domain: string): DomainPack {
  const file = packFile(dir, domain);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, domain, "pack.json"), "utf8"));
  } catch (error) {
    throw new Error(
      `${file} could not be read as JSON, so the server will not start: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const errors = packShapeErrors(raw, domain, { complete: false });
  if (errors.length > 0) throw new Error(packShapeMessage(file, errors));
  return raw as DomainPack;
}

/**
 * The installation's own pack, checked in full (required fields too): the
 * server runs this first as it starts, so a pack missing its intents,
 * features or wording stops the start with the file named, not a turn.
 */
export function assertInstallationPack(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): void {
  const { domain } = installationSettings(env, clientsDir);
  const errors = packShapeErrors(domainPack(domain, domainsDir), domain);
  if (errors.length > 0) throw new Error(packShapeMessage(packFile(domainsDir, domain), errors));
}

/**
 * The router names this installation uses that have no adapter, each naming
 * its file (the pack's `router`, the platform's instance.json `router`).
 * The server checks this as it starts, with the router service's adapters.
 */
export function installationRouterErrors(
  adapters: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): string[] {
  const settings = installationSettings(env, clientsDir);
  const pack = domainPack(settings.domain, domainsDir);
  return packRouterErrors(
    [
      { file: packFile(domainsDir, settings.domain), router: pack.router },
      {
        file: join(clientsDir, settings.installation, "instance.json"),
        router: readInstance(env, clientsDir).router,
      },
    ],
    adapters,
  );
}

/**
 * Each installation's instance file, parsed, by its absolute path.
 *
 * Read once per process (E11, docs/industrialisation/21-e11-throughput-profile.md,
 * next PR 1): it was read and parsed with readFileSync several times per
 * turn, about 8% of the API thread's busy time at 50 connections. An edit
 * to instance.json therefore needs an API restart, the same as the domain
 * packs above, the platform's tools.json and the FAQ corpus, which are also
 * read once. Nothing promised a live edit: in the API image `clients/` is
 * read-only (doc 18, section 4, item 5), so a change there is a new image
 * and a restart anyway. Re-reading when the file's modification time
 * changes was measured and not chosen: one stat call per read still costs
 * about a quarter of a read and parse (0.7 against 2.9 microseconds on the
 * shared workspace).
 *
 * The installation's files are therefore in a mixed state. Read once, so an
 * edit needs a restart: instance.json (its branding, placeholders, locale,
 * allowances, router and domain), whether it has a corpus, the corpus
 * itself, tools.json and the domain packs. Still read on every call, so an
 * edit is seen at once: theme.json (platform-theme.ts), logo.json
 * (platform-logo.ts) and the test profiles file (profiles.ts). The developer
 * view's installation panel (`/v1/dev/installation`) can thus show an edited
 * theme or logo next to the branding and locale from before the edit.
 *
 * Keyed by the resolved path, so two installations, or the same installation
 * id under two clients folders (tests use a fresh temporary folder each),
 * never share an entry. A missing or broken file is not kept: the next call
 * tries again, as the FAQ corpus does. The kept value is frozen, so no
 * caller can change what the next caller reads.
 */
const instances = new Map<string, Instance>();

function readInstance(env: NodeJS.ProcessEnv, clientsDir: string): Instance {
  const file = resolve(clientsDir, installationId(env), "instance.json");
  const kept = instances.get(file);
  if (kept) return kept;
  let instance: Instance;
  try {
    instance = deepFreeze(JSON.parse(readFileSync(file, "utf8")) as Instance);
  } catch {
    return {};
  }
  instances.set(file, instance);
  return instance;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** The installation's domain and customer type, from its instance file; savings and personal when it has none. */
export function installationSettings(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): InstallationSettings {
  const instance = readInstance(env, clientsDir);
  return {
    installation: installationId(env),
    domain: instance.domain ?? "savings",
    segment: instance.segments?.[0] ?? "personal",
  };
}

/** The installation's placeholders (its name, published phone number, ...); empty when it has none. */
export function installationPlaceholders(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): Record<string, string> {
  return readInstance(env, clientsDir).placeholders ?? {};
}

/** What this installation allows and offers, from its instance file; empty when it sets none. */
export function installationAllowances(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): Required<Pick<Instance, "approvedLinkHosts" | "approvedPhoneNumbers" | "onlineModels">> {
  const instance = readInstance(env, clientsDir);
  return {
    approvedLinkHosts: instance.approvedLinkHosts ?? [],
    approvedPhoneNumbers: instance.approvedPhoneNumbers ?? [],
    onlineModels: instance.onlineModels ?? [],
  };
}

/**
 * What customers see on this installation: the domain's default wording,
 * overridden by anything the platform sets under `branding`. Keys starting
 * with "_" are notes for people, never wording.
 */
export function installationBranding(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): Branding {
  const settings = installationSettings(env, clientsDir);
  const { _note: _defaultsNote, ...defaults } = domainPack(settings.domain, domainsDir)
    .defaults as DomainPack["defaults"] & { _note?: string };
  const { _note: _brandingNote, ...overrides } = (readInstance(env, clientsDir).branding ??
    {}) as Partial<Branding> & { _note?: string };
  return { assistantName: "Eunomia", ...defaults, ...overrides };
}

/**
 * How this installation writes money, dates and times (fix 8): the core's
 * default, the domain's over it, the platform's over both. A value that
 * fails its check is not used and is listed in `errors` (the installation panel).
 */
export function installationLocale(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): {
  locale: InstallationLocale;
  sources: Record<keyof InstallationLocale, LocaleSource>;
  errors: string[];
} {
  const settings = installationSettings(env, clientsDir);
  return resolveLocale({
    domain: domainPack(settings.domain, domainsDir).locale,
    platform: readInstance(env, clientsDir).locale,
  });
}

/** This installation's safety floor replies, from its domain pack (throws when the pack has none). */
export function installationFloor(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): DomainFloor {
  return domainFloor(domainPack(installationSettings(env, clientsDir).domain, domainsDir));
}

/** The name of this installation's router adapter: its instance's, else its pack's, else the domain's. */
export function installationRouterName(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): string {
  const settings = installationSettings(env, clientsDir);
  const pack = domainPack(settings.domain, domainsDir);
  return readInstance(env, clientsDir).router ?? pack.router ?? pack.domain;
}

/** Where one branding value comes from: the platform's instance file, its domain's defaults, or the core. */
export type BrandingSource = "platform" | "domain" | "core";

/** For each branding value, which layer set it (the developer view's installation panel). */
export function installationBrandingSources(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): Record<keyof Branding, BrandingSource> {
  const settings = installationSettings(env, clientsDir);
  const defaults = domainPack(settings.domain, domainsDir).defaults as Record<string, unknown>;
  const overrides = (readInstance(env, clientsDir).branding ?? {}) as Record<string, unknown>;
  const branding = installationBranding(env, clientsDir, domainsDir);
  return Object.fromEntries(
    Object.keys(branding).map((key) => [
      key,
      key in overrides ? "platform" : key in defaults ? "domain" : "core",
    ]),
  ) as Record<keyof Branding, BrandingSource>;
}

/**
 * The intent a turn runs with in this domain: its own when the pack lists
 * it (and it was understood, or the pack has no fallback); otherwise the
 * pack's fallback. Null: unchanged.
 */
export function intentInDomain(intent: Intent, pack: DomainPack): Intent | null {
  const allowed = pack.intents.includes(intent);
  if (allowed && !(intent === "unknown" && pack.fallbackIntent)) return null;
  return pack.fallbackIntent ?? "unknown";
}
