/**
 * The installation panel's data (GET /v1/dev/installation, owner ask
 * 2026-11-06) and the sentences it is shown in: which domain and platform
 * this is, and where each part (FAQ, tools, models, services, branding)
 * comes from and whether it is set up.
 */
export type ProbeStatus = { status: string; detail?: string };

export type CorpusCheck = {
  folder: string;
  passed: boolean;
  errors: string[];
  warnings: string[];
  documents: number;
  units: number;
  segment: string;
};

export type BrandingFrom = "platform" | "domain" | "core" | "deployment";

export type InstallationPanelView = {
  installation: string;
  domain: string;
  folders: { platform: string | null; domain: string };
  features: { goals: boolean; suggestions: "agent" | "starters" };
  intents: string[];
  fallbackIntent: string | null;
  faq: { source: "corpus" | "builtin" | "none"; corpus: CorpusCheck | null };
  tools: Array<{ name: string; action: string; intents: string[]; data: string }>;
  toolsNotInDomain: string[];
  /** The domain's record tools and the platform's bindings; missing from an older API. */
  records?: {
    file: string | null;
    passed: boolean;
    errors: string[];
    secretName: string | null;
    localHosts: string[];
    tools: Array<{ name: string; source: string; host: string | null }>;
    /** The domain's writes; missing from an older API. */
    writes?: Array<{ name: string; title: string; host: string | null; undoable: boolean }>;
  };
  models: Array<{ id: string; provider: string }>;
  services: {
    database: { kind: "postgres" | "files"; where: string };
    langfuse: { configured: boolean; host: string | null };
    probes: Record<string, ProbeStatus>;
  };
  theme: { file: string | null; passed: boolean; errors: string[]; changed: number };
  logo: { file: string | null; passed: boolean; errors: string[]; shapes: number };
  profiles: {
    file: string | null;
    passed: boolean;
    errors: string[];
    label: string;
    people: number;
  };
  /** Language, currency and time zone, each with its layer; missing from an older API. */
  locale?: {
    values: Array<{ key: string; value: string; from: Exclude<BrandingFrom, "deployment"> }>;
    errors: string[];
  };
  branding: Array<{ key: string; value: string; from: BrandingFrom }>;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function corpusSummary(corpus: CorpusCheck): string {
  const check = corpus.passed
    ? "passes its setup check"
    : `fails its setup check: ${corpus.errors.join("; ")}`;
  return `${corpus.folder}: ${plural(corpus.documents, "document")}, ${plural(corpus.units, "unit")} for ${corpus.segment} customers; ${check}`;
}

/** Where a customer's FAQ question is answered from, and whether that is set up. */
export function faqLine(view: InstallationPanelView): string {
  const { source, corpus } = view.faq;
  if (source === "corpus" && corpus) return `Its own corpus, ${corpusSummary(corpus)}.`;
  if (source === "none")
    return "None: no corpus of its own, and this domain has no built-in passages.";
  const builtIn = "The three built-in passages (no corpus of its own)";
  return corpus
    ? `${builtIn}. The developer switch reads ${corpusSummary(corpus)}.`
    : `${builtIn}.`;
}

export function toolLine(tool: InstallationPanelView["tools"][number]): string {
  return `${tool.name} (${tool.intents.join(", ")}): ${tool.data}`;
}

/** One record tool: where it reads from, or that the platform has not connected it. */
export function recordToolLine(
  tool: NonNullable<InstallationPanelView["records"]>["tools"][number],
): string {
  return tool.host
    ? `${tool.name} (${tool.source}): the platform's system at ${tool.host}, signed requests`
    : `${tool.name} (${tool.source}): not connected, so its questions go to the FAQ`;
}

/** One write: where it is sent once the customer confirms, or that no card is offered. */
export function writeLine(
  write: NonNullable<NonNullable<InstallationPanelView["records"]>["writes"]>[number],
): string {
  if (!write.host) return `${write.name} (${write.title}): not connected, so no card is offered`;
  return `${write.name} (${write.title}): the platform's system at ${write.host}, sent only when the customer confirms on the card${write.undoable ? "" : "; the platform cannot undo it, and the card says so"}`;
}

/** The platform's tools.json: absent, refused (with why), or checked. */
export function recordsLine(records: NonNullable<InstallationPanelView["records"]>): string {
  if (!records.file) return "No tools.json: no record tool is connected.";
  if (!records.passed) return `${records.file} fails its check, so nothing is connected:`;
  return `${records.file}: checked; requests signed with ${records.secretName ?? "?"} (its value is never shown).`;
}

/** "openai: 3 models; ollama: 3 models", or a sentence saying no live model can answer. */
export function modelsLine(models: InstallationPanelView["models"]): string {
  if (models.length === 0) return "No live model has credentials: every reply is the offline one.";
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  return [...counts]
    .map(([provider, count]) => `${provider}: ${plural(count, "model")}`)
    .join("; ");
}

export function databaseLine(database: InstallationPanelView["services"]["database"]): string {
  return database.kind === "postgres"
    ? `Postgres at ${database.where}`
    : `Files in ${database.where}: nothing survives a new container`;
}

export function probeLine(name: string, probe: ProbeStatus): string {
  return `${name}: ${probe.status}${probe.detail ? ` (${probe.detail})` : ""}`;
}

/** Which layer set a branding value, with the file to change it in. */
export function brandingFromLabel(from: BrandingFrom, view: InstallationPanelView): string {
  switch (from) {
    case "platform":
      return `platform (${view.folders.platform ?? "clients"}/instance.json)`;
    case "domain":
      return `domain default (${view.folders.domain}/pack.json)`;
    case "deployment":
      return "deployment setting (environment)";
    case "core":
      return "core default";
  }
}

/** Whose look this is: the base theme, the platform's (and how much it changes), or a refused file. */
export function themeLine(theme: InstallationPanelView["theme"]): string {
  if (!theme.file) return "The base theme (no theme file of its own).";
  if (!theme.passed) return `${theme.file} fails its check, so the base theme is shown:`;
  return `${theme.file}: ${theme.changed} token${theme.changed === 1 ? "" : "s"} over the base theme; contrast and values checked.`;
}

/** Whose mark this is: the built-in one, the platform's, or a refused file. */
export function logoLine(logo: InstallationPanelView["logo"]): string {
  if (!logo.file) return "The built-in mark (no logo of its own).";
  if (!logo.passed) return `${logo.file} fails its check, so the built-in mark is shown:`;
  return `${logo.file}: ${plural(logo.shapes, "shape")} in the theme's logo colours; checked.`;
}

/** Where the test profiles come from, or the file that was refused. */
export function profilesLine(profiles: InstallationPanelView["profiles"]): string {
  if (!profiles.file) return "No test profiles for this installation.";
  if (!profiles.passed) return `${profiles.file} fails its check, so nobody is shown:`;
  return `${profiles.file}: ${profiles.people === 1 ? "1 person" : `${profiles.people} people`}; checked.`;
}
