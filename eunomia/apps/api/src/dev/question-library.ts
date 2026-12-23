/**
 * The question library behind the Scenario Player and the coverage run
 * (owner ask 2026-11-04): every question in this repo's datasets, plus any
 * folders a developer names in EUNOMIA_EXTRA_QUESTION_DIRS, so datasets kept
 * elsewhere on their machine can be played without being copied in here.
 *
 * A row is one scenario. `input.question` (or `input.message`) is a single
 * prompt; `input.turns`
 * is a series, where a turn is a string or an object whose `user`,
 * `content` or `question` field is what the customer says (any `assistant`
 * field is the old expected reply and is not played). A line that is not
 * such a row is skipped and counted, never guessed at.
 */
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import {
  domainPack,
  DOMAINS_DIR,
  REPO_DOMAINS_DIR,
  installationPlaceholders,
  installationSettings,
} from "../domain/domain-pack.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";

export interface QuestionScenario {
  /** The row's own id, or its line number when it has none. */
  id: string;
  /** What the customer says, in order: one entry for a single prompt. */
  turns: string[];
  /** The customer the row asks as, when it names one (`input.token`). */
  token?: string;
}

export interface QuestionSet {
  /** The file, relative to the folder it came from, e.g. "platform-faq.jsonl". */
  source: string;
  /** The folder it came from, so two files with one name stay apart. */
  folder: string;
  scenarios: QuestionScenario[];
  /** Lines that were not a question row. */
  skipped: number;
}

/** The repo's own eval datasets, in the evals package. */
export const REPO_DATASETS_DIR = resolve(
  import.meta.dirname,
  "../../../../packages/evals/data/datasets",
);
/** The question library's sets, written for the Scenario Player and the coverage run: questions only, no expected answers. */
export const REPO_QUESTIONS_DIR = resolve(
  import.meta.dirname,
  "../../../../packages/evals/data/questions",
);

function turnText(turn: unknown): string | null {
  if (typeof turn === "string") return turn.trim() || null;
  if (turn && typeof turn === "object") {
    const record = turn as Record<string, unknown>;
    for (const key of ["user", "content", "question"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

/** Turns one JSONL file's text into scenarios. */
export function parseQuestionFile(text: string): {
  scenarios: QuestionScenario[];
  skipped: number;
} {
  const scenarios: QuestionScenario[] = [];
  let skipped = 0;
  text.split("\n").forEach((line, index) => {
    if (!line.trim()) return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      skipped += 1;
      return;
    }
    const record = (row ?? {}) as Record<string, unknown>;
    const input = (record.input ?? {}) as Record<string, unknown>;
    const single = input.question ?? input.message;
    const turns =
      typeof single === "string"
        ? [turnText(single)]
        : Array.isArray(input.turns)
          ? input.turns.map(turnText)
          : [];
    const said = turns.filter((turn): turn is string => turn !== null);
    if (said.length === 0) {
      skipped += 1;
      return;
    }
    scenarios.push({
      id: typeof record.id === "string" ? record.id : `line-${index + 1}`,
      turns: said,
      ...(typeof input.token === "string" ? { token: input.token } : {}),
    });
  });
  return { scenarios, skipped };
}

async function jsonlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : jsonlFiles(path);
      return entry.name.endsWith(".jsonl") ? [path] : [];
    }),
  );
  return nested.flat().sort();
}

/**
 * The folders to read: the installation's domain's (its pack's `questions`),
 * the installation's own `clients/<id>/questions` when it has one, then any
 * the developer named. A domain that names none has none: never another
 * domain's.
 */
export function questionDirs(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): string[] {
  const root = resolve(domainsDir, "..");
  const { domain, installation } = installationSettings(env, clientsDir);
  const own = join(clientsDir, installation, "questions");
  const extra = (env.EUNOMIA_EXTRA_QUESTION_DIRS ?? "")
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter(Boolean);
  return [
    ...(domainPack(domain, domainsDir).questions?.folders ?? []).map((dir) => resolve(root, dir)),
    // Red-team sets written for every domain (injection, personal data): shared, never a domain's own.
    join(domainsDir, "core", "questions"),
    ...(existsSync(own) ? [own] : []),
    ...extra,
  ];
}

/** The repository's root: a question folder inside it is the repository's own, never "local". */
export const REPO_ROOT = resolve(REPO_DOMAINS_DIR, "..");

/** Whether a question folder is part of this repository (a domain's, an installation's, the evals'). */
export function inRepo(folder: string, root: string = REPO_ROOT): boolean {
  const rel = relative(root, resolve(folder));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** What fills {{placeholders}}: the pack's named instance, then the installation's own over it. */
export function questionPlaceholders(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
  domainsDir: string = DOMAINS_DIR,
): Record<string, string> {
  const { domain } = installationSettings(env, clientsDir);
  const from = domainPack(domain, domainsDir).questions?.placeholdersFrom;
  let base: Record<string, string> = {};
  if (from) {
    try {
      base =
        (
          JSON.parse(readFileSync(resolve(domainsDir, "..", from), "utf8")) as {
            placeholders?: Record<string, string>;
          }
        ).placeholders ?? {};
    } catch {
      // No such instance: the questions still play, with their placeholders as written.
    }
  }
  return { ...base, ...installationPlaceholders(env, clientsDir) };
}

/** Every question set in the folders; a folder that cannot be read is reported, not fatal. */
export async function loadQuestionLibrary(
  dirs: string[],
): Promise<{ sets: QuestionSet[]; unreadable: string[] }> {
  const sets: QuestionSet[] = [];
  const unreadable: string[] = [];
  for (const folder of dirs) {
    let files: string[];
    try {
      files = await jsonlFiles(folder);
    } catch {
      unreadable.push(folder);
      continue;
    }
    for (const file of files) {
      const parsed = parseQuestionFile(await readFile(file, "utf8"));
      if (parsed.scenarios.length === 0) continue;
      sets.push({ source: relative(folder, file), folder, ...parsed });
    }
  }
  return { sets, unreadable };
}
