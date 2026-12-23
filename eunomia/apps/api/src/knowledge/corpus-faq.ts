/**
 * The FAQ answered from an installation's own corpus (roadmap 9 and 15,
 * owner ask 2026-11-06), instead of Eunomia's three built-in passages. The
 * bundle (instance.json, corpus/*.md, links.json) passes the setup check or
 * is not used: a bundle with problems fails closed, never half-answers.
 * Search is the unit search (whole question-and-answer units, the
 * customer's own segment, question words weighted) and follows reviewed
 * links one step; placeholders are filled from the instance.
 *
 * Which source answers is chosen per turn in the developer view (and
 * recorded with the turn), so the two can be compared in an experiment.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  checkBundle,
  fillPlaceholders,
  followLinks,
  loadBundle,
  terms,
  unitSearch,
} from "@eunomia/knowledge";

/** Words every question has: a match on these alone is no match. */
const QUESTION_WORDS = new Set(
  "what whats when where which who whom whose why how can could would should will do does did is are was were has have had get i im ive am the and for with from your you our not but its by on in of to at as or any all".split(
    " ",
  ),
);
import type { FaqSearch } from "@eunomia/tools/kit";
import { CLIENTS_DIR, installationId } from "../shared/installation-paths.js";
import { domainPack, installationSettings } from "../domain/domain-pack.js";

/** "none": the domain has no built-in passages and this installation no corpus. */
export type FaqSource = "builtin" | "corpus" | "none";

/**
 * The answer of `hasCorpus` per installation folder (absolute path), kept for
 * the life of the process (E11, docs/industrialisation/21-e11-throughput-profile.md,
 * next PR 1): it was two existsSync calls on every turn. Like the corpus
 * itself (`corpusFaqSearch`, loaded once) and instance.json
 * (domain/domain-pack.ts), adding or removing a corpus needs an API restart.
 * "No corpus folder" is kept too: an installation without a corpus, the
 * usual case, is asked on every turn. A "no" whose only cause is a missing
 * instance.json is not kept, the same as a failed read of instance.json in
 * domain-pack.ts: once that file is there, the next call sees the corpus.
 */
const corpusPresent = new Map<string, boolean>();

/** Whether an installation keeps its own FAQ corpus (`clients/<id>/corpus`). */
export function hasCorpus(client: string, clientsDir: string = CLIENTS_DIR): boolean {
  const folder = resolve(clientsDir, client);
  const kept = corpusPresent.get(folder);
  if (kept !== undefined) return kept;
  if (!existsSync(join(folder, "corpus"))) {
    corpusPresent.set(folder, false);
    return false;
  }
  if (!existsSync(join(folder, "instance.json"))) return false;
  corpusPresent.set(folder, true);
  return true;
}

/**
 * The corpus the FAQ step reads: the installation's own, when it has one;
 * otherwise (Eunomia has none of its own yet) the one named in
 * EUNOMIA_FAQ_CORPUS, then the fictional Tidewell, for the developer view's
 * switch.
 */
export function faqCorpusClient(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): string {
  const installation = installationId(env);
  if (hasCorpus(installation, clientsDir)) return installation;
  return env.EUNOMIA_FAQ_CORPUS?.trim() || "tidewell";
}

/**
 * Where the FAQ step searches by default: the installation's own corpus when
 * it has one (measured through the real turn first, `pnpm eval:faq-turns`),
 * the built-in passages when it has none. The developer view may override
 * it either way; production never can.
 */
export function defaultFaqSource(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): FaqSource {
  if (hasCorpus(installationId(env), clientsDir)) return "corpus";
  return domainHasBuiltinFaq(env, clientsDir) ? "builtin" : "none";
}

/** The built-in passages are about savings: only a domain whose pack says so may use them. */
function domainHasBuiltinFaq(
  env: NodeJS.ProcessEnv,
  clientsDir: string,
  domainsDir?: string,
): boolean {
  const { domain } = installationSettings(env, clientsDir);
  return domainPack(domain, domainsDir).features.builtinFaq === true;
}

/** Finds nothing, so the turn says it has no answer and offers a person. */
const NO_FAQ_SEARCH: FaqSearch = () => [];

export interface TurnFaq {
  /** Undefined: the built-in passages. */
  search: FaqSearch | undefined;
  /** What actually answers this turn, recorded with it. */
  source: FaqSource;
}

/**
 * What one turn searches. A corpus that fails its setup check is not used;
 * the turn falls back to the built-in passages only in a domain they belong
 * to. A council whose corpus is broken finds nothing rather than being
 * answered from savings passages.
 */
export async function turnFaq(
  chosen: FaqSource,
  onCorpusError: (error: unknown) => void,
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir?: string,
): Promise<TurnFaq> {
  const builtinAllowed = domainHasBuiltinFaq(env, clientsDir, domainsDir);
  if (chosen === "corpus") {
    try {
      return {
        search: await corpusFaqSearch(faqCorpusClient(env, clientsDir), clientsDir),
        source: "corpus",
      };
    } catch (error) {
      onCorpusError(error);
    }
  }
  return builtinAllowed
    ? { search: undefined, source: "builtin" }
    : { search: NO_FAQ_SEARCH, source: "none" };
}

const loaded = new Map<string, Promise<FaqSearch>>();

/** The corpus search for one client bundle, loaded and checked once per process. */
export function corpusFaqSearch(
  client: string = faqCorpusClient(),
  clientsDir: string = CLIENTS_DIR,
): Promise<FaqSearch> {
  const key = `${clientsDir}:${client}`;
  let search = loaded.get(key);
  if (!search) {
    search = (async () => {
      const bundle = await loadBundle(join(clientsDir, client));
      const report = checkBundle(bundle);
      if (!report.passed) {
        throw new Error(`FAQ corpus ${client} failed its setup check: ${report.errors.join("; ")}`);
      }
      const { units } = report;
      // The customer type the corpus is searched for: the client's own first segment (residents for a council).
      const segment =
        (
          JSON.parse(await readFile(join(clientsDir, client, "instance.json"), "utf8")) as {
            segments?: string[];
          }
        ).segments?.[0] ?? "personal";
      /**
       * A weak match is never an answer (FAQ design): a hit must share a
       * content word with the question, not only "what" or "how". Before,
       * "What's my balance?" on a council's FAQ got its contact passage.
       */
      const sharesContent = (query: string, unitId: string) => {
        const unit = units.find((u) => u.id === unitId);
        if (!unit) return false;
        const words = new Set(terms(`${unit.question} ${unit.answer}`));
        return terms(query).some(
          (term) => term.length >= 3 && !QUESTION_WORDS.has(term) && words.has(term),
        );
      };
      return (query: string, limit: number) =>
        followLinks(
          unitSearch(units, query, { segment, limit }).filter((hit) =>
            sharesContent(query, hit.id),
          ),
          units,
          bundle.links ?? [],
        )
          .map((hit) => units.find((unit) => unit.id === hit.id))
          .filter((unit) => unit !== undefined)
          .map((unit) => ({
            faqId: unit.id,
            title: fillPlaceholders(unit.question, bundle.placeholders),
            excerpt: fillPlaceholders(unit.answer, bundle.placeholders),
          }));
    })();
    // A failed load is not cached: the next turn tries again after the bundle is fixed.
    search.catch(() => loaded.delete(key));
    loaded.set(key, search);
  }
  return search;
}
