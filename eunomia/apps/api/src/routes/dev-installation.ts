/**
 * The installation panel (owner ask 2026-11-06, roadmap 15): which domain
 * and platform this server serves and, for each part, whether it is set up
 * and where it comes from: the FAQ (its corpus, whether the corpus passes
 * its setup check, or the built-in passages), the domain's tools and their
 * data, the models and services that have credentials, the database, and
 * which layer set each branding value. It reads the same installation
 * folder the turn reads, so what it shows is what a customer gets.
 *
 * No secret is ever shown: a key is "set" or "not set", a database address
 * loses its password. Off (404) wherever developer tools are off.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { checkBundle, loadBundle } from "@eunomia/knowledge";
import { sampleDataFiles } from "@eunomia/tools";
import { authenticateRequest } from "../auth/auth.js";
import { assistantProfileFromEnv } from "../agent/assistant-profile.js";
import { availableOnlineModels } from "../agent/online-composer.js";
import { recordTools } from "../domain/records.js";
import { loadToolBindings } from "../platform/tool-bindings.js";
import { writeSpecs } from "../domain/writes.js";
import { getToolAuthorityRegistry, toolRulesInDomain } from "../agent/tool-authority-policy.js";
import { CLIENTS_DIR, shownPath } from "../shared/installation-paths.js";
import {
  DOMAINS_DIR,
  domainPack,
  installationBranding,
  installationBrandingSources,
  installationLocale,
  installationSettings,
  type Branding,
} from "../domain/domain-pack.js";
import type { InstallationLocale, LocaleSource } from "../domain/locale.js";
import { installationLogo, type InstallationLogo } from "../domain/platform-logo.js";
import { installationProfiles, type InstallationProfiles } from "../domain/profiles.js";
import { installationTheme, type InstallationTheme } from "../domain/platform-theme.js";
import { defaultFaqSource, faqCorpusClient, hasCorpus } from "../knowledge/corpus-faq.js";
import type { ProbeResult } from "../shared/dependency-probes.js";
import { langfuseConfigFromEnv } from "../trace/langfuse-sink.js";

/**
 * The folder above the clients folder: with EUNOMIA_CLIENTS_DIR unset, the
 * repository folder `clients/` and `domains/` sit in, and paths are shown from
 * here. With it set, shownPath shows them from the configured folder instead.
 */
const ROOT = resolve(CLIENTS_DIR, "..");

export interface CorpusCheck {
  /** Where the corpus lives, from the repository root. */
  folder: string;
  passed: boolean;
  errors: string[];
  warnings: string[];
  documents: number;
  units: number;
  /** The customer type it is searched for. */
  segment: string;
}

export interface InstallationPanelView {
  installation: string;
  domain: string;
  folders: {
    /** Null when the installation has no folder: every setting is the domain's default. */
    platform: string | null;
    domain: string;
  };
  features: { goals: boolean; suggestions: "agent" | "starters" };
  /** The intents this domain allows; a question outside them goes to `fallbackIntent`. */
  intents: string[];
  fallbackIntent: string | null;
  faq: {
    /** Where a customer's FAQ question is answered from today. */
    source: "corpus" | "builtin" | "none";
    /** The corpus the turn reads (its own), or the one the developer view's switch would read. */
    corpus: CorpusCheck | null;
  };
  tools: Array<{
    name: string;
    action: string;
    intents: string[];
    /** Where its answer comes from. */
    data: string;
  }>;
  /** Savings tools this domain never runs. */
  toolsNotInDomain: string[];
  /**
   * The domain's record tools and where the platform binds them
   * (clients/<id>/tools.json, docs/platform-tools.md). The secret's name is
   * shown, never its value.
   */
  records: {
    file: string | null;
    passed: boolean;
    errors: string[];
    secretName: string | null;
    /** Hosts sent to a loopback address by the local-development setting. */
    localHosts: string[];
    tools: Array<{ name: string; source: string; host: string | null }>;
    /** The domain's writes (giving notice), each confirmed by the customer on a card. */
    writes: Array<{ name: string; title: string; host: string | null; undoable: boolean }>;
  };
  models: Array<{ id: string; provider: string }>;
  services: {
    database: { kind: "postgres" | "files"; where: string };
    langfuse: { configured: boolean; host: string | null };
    /** Live checks of the optional services, as /ready reports them. */
    probes: Record<string, ProbeResult>;
  };
  /** The platform's theme file and its check (contrast, known tokens). */
  theme: Pick<InstallationTheme, "file" | "passed" | "errors"> & { changed: number };
  /** The platform's logo file and its check (shapes and theme paints only). */
  logo: Pick<InstallationLogo, "file" | "passed" | "errors"> & { shapes: number };
  /** The test profiles' file and its check. */
  profiles: Pick<InstallationProfiles, "file" | "passed" | "errors" | "label"> & { people: number };
  /** Language, currency and time zone (fix 8), each with the layer that set it; values that failed are listed, not used. */
  locale: {
    values: Array<{ key: keyof InstallationLocale; value: string; from: LocaleSource }>;
    errors: string[];
  };
  branding: Array<{
    key: keyof Branding;
    value: string;
    from: "platform" | "domain" | "core" | "deployment";
  }>;
}

export interface DevInstallationDeps {
  /** The live service checks (the server's DependencyProbes). */
  probes: () => Promise<Record<string, ProbeResult>>;
  /** The database the stores use; null: files under the API's data folder. */
  databaseUrl: string | null;
  env?: NodeJS.ProcessEnv;
  clientsDir?: string;
  domainsDir?: string;
}

const shown = (path: string, env: NodeJS.ProcessEnv) => shownPath(path, ROOT, env) || ".";

/** A database address without its password: "postgres://eunomia@127.0.0.1:5433/eunomia". */
export function databaseWhere(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.password = "";
    return parsed.toString();
  } catch {
    return "set (not a URL)";
  }
}

async function checkCorpus(
  client: string,
  clientsDir: string,
  env: NodeJS.ProcessEnv,
): Promise<CorpusCheck> {
  const folder = join(clientsDir, client, "corpus");
  try {
    const bundle = await loadBundle(join(clientsDir, client));
    const report = checkBundle(bundle);
    return {
      folder: shown(folder, env),
      passed: report.passed,
      errors: report.errors,
      warnings: report.warnings,
      documents: bundle.documents.length,
      units: report.units.length,
      segment: installationSegment(client, clientsDir),
    };
  } catch (error) {
    return {
      folder: shown(folder, env),
      passed: false,
      errors: [error instanceof Error ? error.message : "the corpus could not be read"],
      warnings: [],
      documents: 0,
      units: 0,
      segment: "unknown",
    };
  }
}

function installationSegment(client: string, clientsDir: string): string {
  return installationSettings({ EUNOMIA_INSTALLATION: client }, clientsDir).segment;
}

export async function installationPanel(deps: DevInstallationDeps): Promise<InstallationPanelView> {
  const env = deps.env ?? process.env;
  const clientsDir = deps.clientsDir ?? CLIENTS_DIR;
  const domainsDir = deps.domainsDir ?? DOMAINS_DIR;
  const settings = installationSettings(env, clientsDir);
  const pack = domainPack(settings.domain, domainsDir);
  const platformFolder = join(clientsDir, settings.installation);

  const source = defaultFaqSource(env, clientsDir);
  const corpusClient = faqCorpusClient(env, clientsDir);
  const corpus = hasCorpus(corpusClient, clientsDir)
    ? await checkCorpus(corpusClient, clientsDir, env)
    : null;

  const registry = getToolAuthorityRegistry();
  const inDomain = toolRulesInDomain(pack.intents);
  const faqData =
    source === "corpus" && corpus
      ? `the installation's own corpus (${corpus.folder})`
      : "the three built-in passages (packages/tools, mock store)";

  const bindings = loadToolBindings(pack, env, clientsDir);
  // Fix 6: the fictional savings data, the platform's own file or the domain's, file by file.
  const sample = sampleDataFiles(env, pathToFileURL(`${clientsDir}/`));
  const platformReads = [...bindings.reads.values()];
  const savingsData =
    platformReads.length > 0
      ? `the platform's own system (${[...new Set(platformReads.map((read) => read.url.host))].join(", ")})`
      : `fictional savings data (${[sample.accounts, sample.products]
          .map((url) => shown(fileURLToPath(url), env))
          .join(", ")})`;
  const profile = assistantProfileFromEnv(env);
  const branding = installationBranding(env, clientsDir, domainsDir);
  const sources = installationBrandingSources(env, clientsDir, domainsDir);
  const deployed: Partial<Record<keyof Branding, string>> = {
    ...(env.EUNOMIA_ASSISTANT_NAME?.trim() ? { assistantName: profile.name } : {}),
    ...(env.EUNOMIA_PLATFORM_NAME?.trim() ? { platformName: profile.platform } : {}),
  };
  const langfuse = langfuseConfigFromEnv(env);
  const theme = installationTheme(env, clientsDir);
  const profiles = installationProfiles(env, clientsDir);
  const logo = installationLogo(env, clientsDir);
  const locale = installationLocale(env, clientsDir, domainsDir);

  return {
    installation: settings.installation,
    domain: settings.domain,
    folders: {
      platform: existsSync(join(platformFolder, "instance.json"))
        ? shown(platformFolder, env)
        : null,
      domain: shown(join(domainsDir, settings.domain), env),
    },
    features: pack.features,
    intents: pack.intents,
    fallbackIntent: pack.fallbackIntent,
    faq: { source, corpus },
    tools: inDomain.map((rule) => ({
      name: rule.tool,
      action: rule.action,
      intents: [...rule.allowedIntents],
      data: rule.tool === "searchFaq" ? faqData : savingsData,
    })),
    toolsNotInDomain: registry.filter((rule) => !inDomain.includes(rule)).map((rule) => rule.tool),
    records: {
      file: bindings.file,
      passed: bindings.passed,
      errors: bindings.errors,
      secretName: bindings.secretName,
      localHosts: bindings.localHosts,
      tools: Object.entries(recordTools(pack)).map(([name, spec]) => ({
        name,
        source: spec.source,
        host: bindings.bindings.get(name)?.url.host ?? null,
      })),
      writes: Object.entries(writeSpecs(pack)).map(([name, spec]) => ({
        name,
        title: spec.title,
        host: bindings.writes.get(name)?.url.host ?? null,
        undoable: bindings.writes.get(name)?.undoable === true,
      })),
    },
    models: availableOnlineModels(env).map((model) => ({ id: model.id, provider: model.provider })),
    services: {
      database: deps.databaseUrl
        ? { kind: "postgres", where: databaseWhere(deps.databaseUrl) }
        : { kind: "files", where: "apps/api/data (JSON files)" },
      langfuse: { configured: langfuse !== null, host: langfuse?.host ?? null },
      probes: await deps.probes(),
    },
    theme: {
      file: theme.file,
      passed: theme.passed,
      errors: theme.errors,
      changed: Object.values(theme.overrides).reduce((n, vars) => n + Object.keys(vars).length, 0),
    },
    logo: {
      file: logo.file,
      passed: logo.passed,
      errors: logo.errors,
      shapes: logo.logo?.shapes.length ?? 0,
    },
    profiles: {
      file: profiles.file,
      passed: profiles.passed,
      errors: profiles.errors,
      label: profiles.label,
      people: profiles.people.length,
    },
    locale: {
      values: (Object.keys(locale.locale) as Array<keyof InstallationLocale>).map((key) => ({
        key,
        value: locale.locale[key],
        from: locale.sources[key],
      })),
      errors: locale.errors,
    },
    branding: (Object.keys(branding) as Array<keyof Branding>).map((key) => {
      const value = branding[key];
      const deployment = deployed[key];
      return {
        key,
        value: deployment ?? (Array.isArray(value) ? value.join(" · ") : (value ?? "")),
        from: deployment ? "deployment" : sources[key],
      };
    }),
  };
}

export function registerDevInstallationRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: DevInstallationDeps,
): void {
  app.get("/v1/dev/installation", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send({ error: "not found" });
    return installationPanel(deps);
  });
}
