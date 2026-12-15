/**
 * Labelled turns (roadmap 15a, owner ask 2026-11-06): a person's verdict on
 * a turn played in the developer view, in four classes, with a free note on
 * the first thing that went wrong (error analysis: the failure kinds are
 * grouped from these notes later, never written in advance).
 *
 * Rows are kept in git, in the installation's own folder
 * (`clients/<installation>/labels/<set>.labelled.jsonl`), because they come
 * from the developer tools, which are off in production and play fictional
 * customers only. Labels on real customers' turns hold their words and
 * belong in the database, never in git (roadmap 11a).
 *
 * One row per labeller per turn: labelling the same turn again replaces that
 * person's row, and two people's rows stay side by side, so agreement
 * between people can be measured (roadmap 14).
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ConversationStore } from "../conversation/store.js";
import type { TurnContext } from "../trace/run-context.js";
import { SerialQueue } from "../shared/serial-queue.js";

export const VERDICTS = ["answered_fully", "partially_answered", "not_covered", "wrong"] as const;
export type Verdict = (typeof VERDICTS)[number];

/**
 * What each class means, as the labeller is shown it (docs/scenario-player-loop.md,
 * step 8). A label is a judgement against these words: change them and the
 * rubric version changes, so labels made under the old words are no longer
 * carried to later runs ("needs a label"), never assumed to still hold.
 */
export const LABEL_RUBRIC: Record<Verdict, string> = {
  answered_fully: "Answered fully",
  partially_answered: "Partially answered",
  not_covered: "Not covered (not from our sources)",
  wrong: "Wrong",
};

/** The first 12 hex characters of the SHA-256 of the rubric, classes in order. */
export const LABEL_RUBRIC_VERSION = createHash("sha256")
  .update(VERDICTS.map((v) => `${v}: ${LABEL_RUBRIC[v]}`).join("\n"))
  .digest("hex")
  .slice(0, 12);

export interface TurnSeen {
  traceId: string;
  question: string;
  reply: string;
  intent: string;
  toolCalled: string | null;
  card: { title: string; rows: Array<{ label: string; value: string }> } | null;
  at: string;
  /** What the turn ran against; null for turns stored before it was recorded. */
  context: TurnContext | null;
}

export interface LabelInput {
  verdict: Verdict;
  /** The first thing that went wrong, in the labeller's words. */
  note: string;
  /** For a question with one right value: the value a full answer shows (becomes `mustShow`). */
  expectedValue?: string;
  labeller: string;
  /** The question set and scenario the turn was played from, when played from one. */
  set?: string;
  scenarioId?: string;
  experimentId?: string;
}

export interface LabelledRow {
  id: string;
  input: { question: string; customerId: string };
  expected_output: { verdict: Verdict; note: string; expectedValue?: string };
  observed: Omit<TurnSeen, "question" | "traceId" | "at" | "context">;
  /**
   * What the labelled turn ran against: the model that answered, the
   * classifier, the prompt and data versions and the code. The verdict is
   * about that answer, in that context; null for turns stored before
   * 2026-11-06, which cannot be told apart.
   */
  context: TurnContext | null;
  metadata: {
    status: "active";
    category: "labelled_turn";
    /** The rubric the verdict was given against; absent on labels made before 2026-11-22. */
    rubricVersion?: string;
    provenance: {
      source: "scenario_player";
      addedBy: string;
      reason: string;
      traceId: string;
      turnAt: string;
      labelledAt: string;
      installation: string;
      set?: string;
      scenarioId?: string;
      experimentId?: string;
    };
  };
}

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

/** A set name safe as a file name: "routing-intent.jsonl" becomes "routing-intent". */
export function labelFileName(set: string | undefined): string {
  const base = (set ?? "unsorted").replace(/\.jsonl$/, "").replace(/[^a-z0-9._-]+/gi, "-");
  return `${base || "unsorted"}.labelled.jsonl`;
}

export function labelledRow(
  turn: TurnSeen,
  customerId: string,
  label: LabelInput,
  installation: string,
  labelledAt: string,
): LabelledRow {
  return {
    id: `label-${turn.traceId}-${label.labeller}`,
    input: { question: turn.question, customerId },
    expected_output: {
      verdict: label.verdict,
      note: label.note,
      ...(label.expectedValue ? { expectedValue: label.expectedValue } : {}),
    },
    observed: {
      reply: turn.reply,
      intent: turn.intent,
      toolCalled: turn.toolCalled,
      card: turn.card,
    },
    context: turn.context,
    metadata: {
      status: "active",
      category: "labelled_turn",
      rubricVersion: LABEL_RUBRIC_VERSION,
      provenance: {
        source: "scenario_player",
        addedBy: label.labeller,
        reason: "A person's verdict on a turn played in the developer view.",
        traceId: turn.traceId,
        turnAt: turn.at,
        labelledAt,
        installation,
        ...(label.set ? { set: label.set } : {}),
        ...(label.scenarioId ? { scenarioId: label.scenarioId } : {}),
        ...(label.experimentId ? { experimentId: label.experimentId } : {}),
      },
    },
  };
}

export class LabelFileStore {
  private readonly serial = new SerialQueue();

  /** EUNOMIA_CLIENT_FILES_DIR moves these files elsewhere (end-to-end runs use a temporary folder). */
  public constructor(
    public readonly clientsDir: string = process.env.EUNOMIA_CLIENT_FILES_DIR?.trim() ||
      CLIENTS_DIR,
  ) {}

  public pathFor(installation: string, set: string | undefined): string {
    return join(this.clientsDir, installation, "labels", labelFileName(set));
  }

  /** Every label of one installation, from all its label files. */
  public async all(installation: string): Promise<LabelledRow[]> {
    const dir = join(this.clientsDir, installation, "labels");
    let files: string[] = [];
    try {
      files = (await readdir(dir)).filter((file) => file.endsWith(".labelled.jsonl"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const rows: LabelledRow[] = [];
    for (const file of files) {
      const text = await readFile(join(dir, file), "utf8");
      for (const line of text.split("\n")) {
        if (line.trim() !== "") rows.push(JSON.parse(line) as LabelledRow);
      }
    }
    return rows;
  }

  /** Writes the row, replacing this labeller's earlier row for the same turn. */
  public async save(installation: string, set: string | undefined, row: LabelledRow) {
    const path = this.pathFor(installation, set);
    return this.serial.run(async () => {
      let lines: string[] = [];
      try {
        lines = (await readFile(path, "utf8")).split("\n").filter((line) => line.trim() !== "");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const kept = lines.filter((line) => (JSON.parse(line) as { id: string }).id !== row.id);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, [...kept, JSON.stringify(row)].join("\n") + "\n", "utf8");
      return { path, replaced: kept.length < lines.length };
    });
  }
}

/**
 * What the signed-in customer was shown on one turn, read from the server's
 * own conversation store: never taken from the browser, and never another
 * customer's turn.
 */
export async function findTurnSeen(
  conversations: ConversationStore,
  customerId: string,
  traceId: string,
): Promise<TurnSeen | null> {
  for (const conversation of await conversations.forCustomer(customerId)) {
    const turn = conversation.turns.find((t) => t.traceId === traceId);
    if (turn) {
      return {
        traceId: turn.traceId,
        question: turn.userMessage,
        reply: turn.reply,
        intent: turn.intent,
        toolCalled: turn.toolCalled,
        card: turn.card ?? null,
        at: turn.at,
        context: turn.context ?? null,
      };
    }
  }
  return null;
}

export interface ReadinessView {
  /** Per question set: how many questions it has, how many were labelled, and how. */
  sets: Array<{ source: string; questions: number; labelled: number }>;
  questions: number;
  labelled: number;
  /** Turns by agreed verdict; a turn whose labellers disagree counts under "disagreement". */
  split: Record<Verdict | "disagreement", number>;
  /** Turns labelled by two or more people, and how many of those agree: the ceiling for any judge. */
  byTwoOrMore: { turns: number; agree: number };
}

/**
 * How far an installation is through labelling (roadmap 15a, the readiness
 * view): questions labelled per set, the four-class split, and agreement
 * between people. A judge's agreement is not shown until there is a judge
 * (roadmap 14); the gate is the installation's eval run.
 */
export function readiness(
  sets: Array<{ source: string; questions: number }>,
  labels: LabelledRow[],
): ReadinessView {
  const byTurn = new Map<string, LabelledRow[]>();
  for (const label of labels) {
    const key = label.metadata.provenance.traceId;
    byTurn.set(key, [...(byTurn.get(key) ?? []), label]);
  }
  const split: ReadinessView["split"] = {
    answered_fully: 0,
    partially_answered: 0,
    not_covered: 0,
    wrong: 0,
    disagreement: 0,
  };
  let multi = 0;
  let agree = 0;
  for (const group of byTurn.values()) {
    const verdicts = new Set(group.map((l) => l.expected_output.verdict));
    const labellers = new Set(group.map((l) => l.metadata.provenance.addedBy));
    if (labellers.size > 1) {
      multi += 1;
      if (verdicts.size === 1) agree += 1;
    }
    split[verdicts.size === 1 ? [...verdicts][0]! : "disagreement"] += 1;
  }
  const scenariosLabelled = (source: string) =>
    new Set(
      labels
        .filter((l) => l.metadata.provenance.set === source && l.metadata.provenance.scenarioId)
        .map((l) => l.metadata.provenance.scenarioId),
    ).size;
  const perSet = sets.map((set) => ({
    source: set.source,
    questions: set.questions,
    labelled: Math.min(set.questions, scenariosLabelled(set.source)),
  }));
  return {
    sets: perSet,
    questions: perSet.reduce((sum, set) => sum + set.questions, 0),
    labelled: perSet.reduce((sum, set) => sum + set.labelled, 0),
    split,
    byTwoOrMore: { turns: multi, agree },
  };
}
