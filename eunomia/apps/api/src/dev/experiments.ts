/**
 * Experiments (roadmap 15a, owner ask 2026-11-06): started first in the
 * developer view (a name and what is being tested), then whatever the
 * Scenario Player plays is attached to it as a run. "Run again" after a code
 * change plays the same questions as a new run of the same experiment, and
 * the two are compared question by question.
 *
 * Kept as files in the installation's own folder, in git, like the labels:
 * `clients/<installation>/experiments/<id>/experiment.json` and
 * `.../runs/<runId>.json`. The developer tools play fictional customers
 * only; runs over real customers' turns belong in the database (11a).
 *
 * Every run records the versions it ran on (prompt fingerprints, data
 * version, reply-check version, release). Two runs whose versions differ are
 * still shown side by side, with each difference named, so a change is never
 * mistaken for one caused by something else (the rule of run-comparability
 * in the evals). A version an older run did not record yet (verifierSet,
 * before 13 December 2026; ruleSets, before 14 December 2026) is named as
 * unknown, not as a difference.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SerialQueue } from "../shared/serial-queue.js";
import { TURN_VERSIONS_ADDED_LATER, type RecordedVersions } from "../trace/versions.js";
import type { Split } from "../scoring/registry.js";
import type { TurnScore } from "../scoring/scored-sets.js";
import type { TurnSeen } from "./labels.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";

export interface Experiment {
  id: string;
  name: string;
  /** What is being tested, in the developer's words. */
  testing: string;
  installation: string;
  createdAt: string;
  createdBy: string;
}

export interface RunTurn extends TurnSeen {
  /** Where the question came from, when played from a set. */
  set?: string;
  /** Its score, when played from a scored dataset (docs/scenario-player-loop.md, step 3). */
  score?: TurnScore;
  scenarioId?: string;
  /** The turn's place in its scenario (0 for a single question). */
  turnIndex: number;
  /** Who it was played as: labels are carried only to the same customer's turns. Absent on older runs. */
  customerId?: string;
}

export interface Run {
  runId: string;
  experimentId: string;
  startedAt: string;
  /** Runs saved before 13 December 2026 lack verifierSet; before 14 December 2026, ruleSets. */
  versions: RecordedVersions;
  /** The commit it played on, and whether the checkout had uncommitted changes; absent on older runs. */
  code?: { commit: string | null; uncommitted: boolean | null };
  /** The run this one plays again, when it was started with "Run again". */
  replays?: string;
  turns: RunTurn[];
  /** The scored datasets this run played, each with every row's result. */
  scored?: ScoredSetResult[];
  /** How the latest play of a scored dataset into this run is going, or how it ended (issue #41). */
  play?: PlayProgress;
}

/**
 * How long a play may go without any update before it is called interrupted:
 * 5 minutes. The server records progress after every try of every row, and one
 * try is a single chat turn (a few seconds, up to about a minute with a slow
 * live model), so 5 minutes of silence means the process that was playing has
 * stopped (a restart or a crash), not that it is slow. Without this rule a
 * play cut off by a restart would read "running" for ever.
 */
export const PLAY_STALE_AFTER_MS = 5 * 60 * 1000;

/** What the player shows when a play has finished: the scorecard summary of the dataset played. */
export interface PlaySummary {
  file: string;
  scorerVersion: string;
  datasetVersion: string;
  splits: Record<Split, { rows: number; passed: number }>;
  /** Rows whose platform system could not be reached (a connection fault, not a failure). */
  unreachable: number;
  failing: Array<{ id: string; split: Split; problems: string[] }>;
  signInRefused: string[];
  guards: Array<{ file: string; rows: number; passed: number; unreachable: number }>;
}

/** The state a play is recorded in; "interrupted" is never stored, it is worked out on reading. */
export interface PlayProgress {
  /** The dataset being played. */
  file: string;
  status: "running" | "done" | "failed";
  /** When the play started (ISO time). */
  startedAt: string;
  /** When progress was last recorded (ISO time); a running play not updated for PLAY_STALE_AFTER_MS is interrupted. */
  updatedAt: string;
  /** Rows played so far, counting the guard sets' rows beside the dataset. */
  played: number;
  /** Rows to play in all: the dataset's own and the guard sets'. */
  total: number;
  /** Why a play failed, in a short plain sentence; only when status is "failed". */
  error?: string;
  /** The results, once the play is done. */
  result?: PlaySummary;
}

/** What a reader is told: the stored state, with a stalled "running" read as "interrupted". */
export type PlayView = Omit<PlayProgress, "status"> & {
  status: PlayProgress["status"] | "interrupted";
};

/** Reads a stored play at the given time (ISO): a running play with no update for too long is interrupted. */
export function playView(play: PlayProgress, nowIso: string): PlayView {
  const silentFor = Date.parse(nowIso) - Date.parse(play.updatedAt);
  if (play.status === "running" && silentFor > PLAY_STALE_AFTER_MS) {
    return { ...play, status: "interrupted" };
  }
  return play;
}

/**
 * One scored dataset as a run played it. Every row's result is kept by id, so
 * runs compare row by row; a held-out row keeps its id, split and result only,
 * never its question or reply, so the person fixing cannot tune against it.
 */
export interface ScoredSetResult {
  file: string;
  scorer: string;
  scorerVersion: string;
  datasetVersion: string;
  playedAt: string;
  /** Offline (the rules) or a live model's reply; absent on older runs (offline). */
  mode?: "offline" | "online";
  model?: string;
  /** Tries per row: a row passed only if every try passed. Absent on older runs (1). */
  tries?: number;
  /** A model shaped at least one turn (its classifier or its reply). */
  modelShaped?: boolean;
  rows: Array<{
    id: string;
    split: Split;
    passed: boolean;
    /** With more than one try: how many passed. */
    passes?: number;
    problems?: string[];
    /** The platform's system could not be reached: the run is not compared. */
    unreachable?: true;
  }>;
  /** Residents the server could not sign in as: their rows are not scored, never counted as failures. */
  signInRefused: string[];
  /**
   * Played as a guard beside another set (step 10): the red-team set, or only
   * the regression rows of a set. A guard play is compared only with guard
   * plays of the same kind, never with a full play of the set.
   */
  guard?: "red-team" | "regression";
}

/** "FSCS limit fix" on 6 Nov 2026 becomes "2026-11-06-fscs-limit-fix". */
export function experimentId(name: string, createdAt: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${createdAt.slice(0, 10)}-${slug || "experiment"}`;
}

const isAddedLater = (key: string) =>
  (TURN_VERSIONS_ADDED_LATER as readonly string[]).includes(key);
const recorded = (versions: RecordedVersions, key: string) =>
  (versions as unknown as Record<string, string | undefined>)[key];

/**
 * The versions two runs differ in, named, e.g. ["classifyPrompt: a1b2 -> c3d4"].
 * A version added later (TURN_VERSIONS_ADDED_LATER) that one run did not record is
 * not a difference: see unknownVersions.
 */
export function versionDifferences(a: RecordedVersions, b: RecordedVersions): string[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys
    .filter((key) => {
      const before = recorded(a, key);
      const after = recorded(b, key);
      if (isAddedLater(key) && (before === undefined || after === undefined)) return false;
      return before !== after;
    })
    .map((key) => `${key}: ${recorded(a, key)} -> ${recorded(b, key)}`);
}

/**
 * The versions added later that one or both runs did not record, named, e.g.
 * ["verifierSet: not recorded on the earlier run"]. They are unknown: the
 * runs may or may not have used the same version, so they are shown, but they
 * do not make the runs incomparable.
 */
export function unknownVersions(a: RecordedVersions, b: RecordedVersions): string[] {
  return TURN_VERSIONS_ADDED_LATER.flatMap((key) => {
    const before = recorded(a, key) === undefined;
    const after = recorded(b, key) === undefined;
    if (!before && !after) return [];
    const where = before && after ? "either run" : before ? "the earlier run" : "the later run";
    return [`${key}: not recorded on ${where}`];
  });
}

export interface TurnComparison {
  key: string;
  question: string;
  before: Pick<RunTurn, "intent" | "toolCalled" | "reply" | "traceId"> | null;
  after: Pick<RunTurn, "intent" | "toolCalled" | "reply" | "traceId"> | null;
  /** What changed between the two runs for this question. */
  changed: Array<"intent" | "tool" | "reply" | "added" | "removed">;
}

export const turnKey = (turn: RunTurn) =>
  turn.scenarioId ? `${turn.set ?? ""}#${turn.scenarioId}#${turn.turnIndex}` : turn.question;

const shape = (turn: RunTurn) => ({
  intent: turn.intent,
  toolCalled: turn.toolCalled,
  reply: turn.reply,
  traceId: turn.traceId,
});

/**
 * Two runs side by side, question by question (by scenario and turn when
 * played from a set, by the words otherwise), with what changed.
 */
export function compareRuns(
  before: Run,
  after: Run,
): {
  comparable: boolean;
  differences: string[];
  /** Versions one run did not record (saved before they were added): shown, never a difference. */
  unknown: string[];
  turns: TurnComparison[];
} {
  const differences = versionDifferences(before.versions, after.versions);
  const unknown = unknownVersions(before.versions, after.versions);
  const earlier = new Map(before.turns.map((turn) => [turnKey(turn), turn]));
  const later = new Map(after.turns.map((turn) => [turnKey(turn), turn]));
  const keys = [...new Set([...earlier.keys(), ...later.keys()])];
  const turns = keys.map((key): TurnComparison => {
    const a = earlier.get(key);
    const b = later.get(key);
    const changed: TurnComparison["changed"] = [];
    if (!a) changed.push("added");
    if (!b) changed.push("removed");
    if (a && b) {
      if (a.intent !== b.intent) changed.push("intent");
      if (a.toolCalled !== b.toolCalled) changed.push("tool");
      if (a.reply !== b.reply) changed.push("reply");
    }
    return {
      key,
      question: (b ?? a)!.question,
      before: a ? shape(a) : null,
      after: b ? shape(b) : null,
      changed,
    };
  });
  return { comparable: differences.length === 0, differences, unknown, turns };
}

export class ExperimentFileStore {
  private readonly serial = new SerialQueue();

  /** EUNOMIA_CLIENT_FILES_DIR moves these files elsewhere (end-to-end runs use a temporary folder). */
  public constructor(
    public readonly clientsDir: string = process.env.EUNOMIA_CLIENT_FILES_DIR?.trim() ||
      CLIENTS_DIR,
  ) {}

  private dir(installation: string, id: string) {
    return join(this.clientsDir, installation, "experiments", id);
  }

  public async create(experiment: Experiment): Promise<Experiment> {
    return this.serial.run(async () => {
      const dir = this.dir(experiment.installation, experiment.id);
      await mkdir(join(dir, "runs"), { recursive: true });
      await writeFile(join(dir, "experiment.json"), `${JSON.stringify(experiment, null, 2)}\n`, {
        flag: "wx",
      }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new ExperimentExistsError(experiment.id);
        throw error;
      });
      return experiment;
    });
  }

  public async get(installation: string, id: string): Promise<Experiment | null> {
    try {
      return JSON.parse(
        await readFile(join(this.dir(installation, id), "experiment.json"), "utf8"),
      ) as Experiment;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  public async list(installation: string): Promise<Experiment[]> {
    let ids: string[] = [];
    try {
      ids = await readdir(join(this.clientsDir, installation, "experiments"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const found = await Promise.all(ids.map((id) => this.get(installation, id)));
    return found
      .filter((experiment): experiment is Experiment => experiment !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async runs(installation: string, id: string): Promise<Run[]> {
    let files: string[] = [];
    try {
      files = await readdir(join(this.dir(installation, id), "runs"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const runs = await Promise.all(
      files
        .filter((file) => file.endsWith(".json"))
        .map(
          async (file) =>
            JSON.parse(
              await readFile(join(this.dir(installation, id), "runs", file), "utf8"),
            ) as Run,
        ),
    );
    return runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  public async startRun(installation: string, run: Run): Promise<Run> {
    return this.serial.run(async () => {
      await writeFile(this.runPath(installation, run), `${JSON.stringify(run, null, 2)}\n`);
      return run;
    });
  }

  /** Adds a turn to a run; the same trace attached twice is kept once. */
  public async attach(installation: string, experiment: string, runId: string, turn: RunTurn) {
    return this.serial.run(async () => {
      const path = join(this.dir(installation, experiment), "runs", `${runId}.json`);
      let run: Run;
      try {
        run = JSON.parse(await readFile(path, "utf8")) as Run;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      if (!run.turns.some((t) => t.traceId === turn.traceId)) run.turns.push(turn);
      await writeFile(path, `${JSON.stringify(run, null, 2)}\n`);
      return run;
    });
  }

  /**
   * The run as stored, or null when there is none. Read in turn with the
   * writes, so a reader never meets a file half written (the page polls
   * while a play is writing).
   */
  public async getRun(installation: string, experiment: string, runId: string) {
    return this.serial.run(() => this.readRun(installation, experiment, runId));
  }

  /** Reads a run's file; only for use inside the queue, where no write is under way. */
  private async readRun(installation: string, experiment: string, runId: string) {
    try {
      return JSON.parse(
        await readFile(join(this.dir(installation, experiment), "runs", `${runId}.json`), "utf8"),
      ) as Run;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /**
   * Starts a play on a run unless one is already running there (one play per
   * run at a time). A play that stopped updating counts as not running, so a
   * run left "running" by a restart can be played again.
   */
  public async claimPlay(
    installation: string,
    experiment: string,
    runId: string,
    play: PlayProgress,
  ): Promise<"started" | "busy" | "no-run"> {
    return this.serial.run(async () => {
      const run = await this.readRun(installation, experiment, runId);
      if (!run) return "no-run";
      if (run.play && playView(run.play, play.startedAt).status === "running") return "busy";
      run.play = play;
      await writeFile(this.runPath(installation, run), `${JSON.stringify(run, null, 2)}\n`);
      return "started";
    });
  }

  /** Changes the recorded play of a run (rows played, finished, failed). */
  public async updatePlay(
    installation: string,
    experiment: string,
    runId: string,
    patch: Partial<PlayProgress>,
    /** The play this update belongs to: an older play that outlived its replay changes nothing. */
    playStartedAt?: string,
  ): Promise<void> {
    await this.serial.run(async () => {
      const run = await this.readRun(installation, experiment, runId);
      if (!run?.play) return;
      if (playStartedAt !== undefined && run.play.startedAt !== playStartedAt) return;
      run.play = { ...run.play, ...patch };
      await writeFile(this.runPath(installation, run), `${JSON.stringify(run, null, 2)}\n`);
    });
  }

  /** Records a scored dataset's results on a run; playing the same file again replaces them. */
  public async recordScored(
    installation: string,
    experiment: string,
    runId: string,
    result: ScoredSetResult,
  ): Promise<Run | null> {
    return this.serial.run(async () => {
      const path = join(this.dir(installation, experiment), "runs", `${runId}.json`);
      let run: Run;
      try {
        run = JSON.parse(await readFile(path, "utf8")) as Run;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      run.scored = [...(run.scored ?? []).filter((s) => s.file !== result.file), result];
      await writeFile(path, `${JSON.stringify(run, null, 2)}\n`);
      return run;
    });
  }

  private runPath(installation: string, run: Run) {
    return join(this.dir(installation, run.experimentId), "runs", `${run.runId}.json`);
  }
}

export class ExperimentExistsError extends Error {
  public constructor(id: string) {
    super(`experiment ${id} already exists`);
    this.name = "ExperimentExistsError";
  }
}
