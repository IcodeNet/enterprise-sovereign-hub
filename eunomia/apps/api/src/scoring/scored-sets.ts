/**
 * An installation's scored datasets, for the Scenario Player
 * (docs/scenario-player-loop.md, step 3): `clients/<id>/datasets/*.jsonl`
 * files that have a scorer in the registry. Each is read with its scorer
 * version and dataset version, and every turn played from it is scored by the
 * same scorer the command-line eval uses.
 *
 * The scorers' context comes from the installation's own files: the domain
 * pack's record tools and the records files for record rows, the corpus and
 * its placeholders for FAQ rows. The FAQ rows are asked from the
 * installation's corpus, as their eval asks them.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkBundle, fillPlaceholders, loadBundle } from "@eunomia/knowledge";
import { readRecordsFolder } from "../dev/records-server.js";
import { domainPack, installationLocale, installationSettings } from "../domain/domain-pack.js";
import { scoreFaqRow, type FaqRow } from "./faq-row.js";
import { scoreGuardRow, type GuardRow } from "./guard-row.js";
import { scoreRecordRow, type RecordRow, type ScoredRecords } from "./record-row.js";
import {
  datasetVersion,
  SCORERS,
  scorerForFile,
  splitOf,
  type ScorerKind,
  type Split,
} from "./registry.js";

export interface ScoredSet {
  /** The dataset file name, e.g. "record-turns.jsonl". */
  file: string;
  scorer: ScorerKind;
  scorerVersion: string;
  datasetVersion: string;
  rows: Array<(RecordRow | FaqRow | GuardRow) & { split: Split }>;
}

/** One played row's score, kept with the run. */
export interface TurnScore {
  scorer: ScorerKind;
  scorerVersion: string;
  datasetVersion: string;
  split: Split;
  passed: boolean;
  problems: string[];
  /** The platform's system could not be reached for this row: a fault, not an answer. */
  unreachable?: true;
}

/** What a played turn returned, as the chat route answers it. */
export interface PlayedBody {
  intent?: string;
  reply?: string;
  toolCalled?: string | null;
  errorClass?: string;
  /** How the turn ended: "reply_served", "input_blocked", "policy_denied", ... */
  outcome?: string;
  toolResult?: { rows?: Array<{ label: string; value: string }> } | null;
  /** The classifier that routed the turn: "rule…" for the rules, else a model id. */
  classifier?: string | null;
  modelMode?: { used: "offline" | "online"; model: string | null };
}

const activeRows = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RecordRow | FaqRow | GuardRow)
    .filter((row) => row.metadata?.status === "active");

/** Every scored dataset of the installation; a file without a scorer is not one. */
export async function loadScoredSets(
  clientsDir: string,
  installation: string,
): Promise<ScoredSet[]> {
  const dir = join(clientsDir, installation, "datasets");
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const sets: ScoredSet[] = [];
  for (const file of names) {
    const scorer = scorerForFile(file);
    if (!scorer) continue;
    const text = await readFile(join(dir, file), "utf8");
    sets.push({
      file,
      scorer,
      scorerVersion: SCORERS[scorer].version,
      datasetVersion: datasetVersion(text),
      rows: activeRows(text).map((row) => ({ ...row, split: splitOf(row) })),
    });
  }
  return sets;
}

/** How a row is asked: its words (placeholders filled), as whom, and from which FAQ source. */
export interface RowRequest {
  message: string;
  /** The resident the row asks as; null asks as whoever is signed in. */
  customer: string | null;
  faqSource?: "corpus";
}

export interface SetScorer {
  request(row: ScoredSet["rows"][number]): RowRequest;
  score(row: ScoredSet["rows"][number], body: PlayedBody): TurnScore;
}

/** The scorer for one set, with its context read once from the installation's files. */
export async function setScorer(
  clientsDir: string,
  installation: string,
  set: ScoredSet,
): Promise<SetScorer> {
  const base = (row: { split: Split }) => ({
    scorer: set.scorer,
    scorerVersion: set.scorerVersion,
    datasetVersion: set.datasetVersion,
    split: row.split,
  });
  if (set.scorer === "record-turns" || set.scorer === "guard-turns") {
    const env = { EUNOMIA_INSTALLATION: installation };
    const { domain } = installationSettings(env, clientsDir);
    const specs = domainPack(domain).records ?? {};
    // Values written as this installation's replies write them (fix 8).
    const { language } = installationLocale(env, clientsDir).locale;
    const records = readRecordsFolder(
      join(clientsDir, installation, "records"),
    ) as unknown as ScoredRecords[];
    if (set.scorer === "guard-turns") {
      return {
        request: (row) => {
          const g = row as GuardRow;
          return { message: g.input.message, customer: g.input.customer };
        },
        score: (row, body) => ({
          ...base(row),
          ...scoreGuardRow(row as GuardRow, body, { specs, records, language }),
        }),
      };
    }
    return {
      request: (row) => {
        const r = row as RecordRow;
        return { message: r.input.question, customer: r.input.customer };
      },
      score: (row, body) => {
        const s = scoreRecordRow(row as RecordRow, body, {
          specs,
          records,
          system: "up",
          language,
        });
        return {
          ...base(row),
          passed: s.passed,
          problems: s.problems,
          ...(s.unreachable ? { unreachable: true as const } : {}),
        };
      },
    };
  }
  const clientDir = join(clientsDir, installation);
  const bundle = await loadBundle(`${clientDir}/`);
  const { units } = checkBundle(bundle);
  const unitQuestions = new Map(
    units.map((unit) => [unit.id, fillPlaceholders(unit.question, bundle.placeholders)]),
  );
  const instance = JSON.parse(await readFile(join(clientDir, "instance.json"), "utf8")) as {
    segments?: string[];
  };
  const segment = instance.segments?.[0] ?? "personal";
  const question = (row: FaqRow) => fillPlaceholders(row.input.question, bundle.placeholders);
  return {
    request: (row) => ({ message: question(row as FaqRow), customer: null, faqSource: "corpus" }),
    score: (row, body) => {
      const s = scoreFaqRow(row as FaqRow, body, {
        question: question(row as FaqRow),
        unitQuestions,
        segment,
      });
      const problems = [
        ...(s.routed ? [] : ["did not reach the FAQ"]),
        ...(s.required ? [] : ["a passage it needs is not shown"]),
        ...(s.forbidden ? ["shows a passage it must not"] : []),
        ...(s.partial ? ["partially answered"] : []),
      ];
      return { ...base(row), passed: s.passed, problems };
    },
  };
}
