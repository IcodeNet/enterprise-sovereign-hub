/**
 * Error analysis in the tool (docs/scenario-player-loop.md, step 9): the
 * labellers' notes on the first thing that went wrong are listed, a person
 * groups them into failure kinds, and each kind is counted and links to the
 * labelled turns that show it.
 *
 * - The kinds come from the notes, never from a list written in advance, and
 *   a person names and assigns them. (A model may later suggest groups; it
 *   never assigns one.)
 * - The four label classes stay the verdict: a kind says what went wrong,
 *   not how bad the answer was.
 * - Only labels that are not "answered fully" and have a note are analysed:
 *   a turn that went right has no first failure.
 *
 * Kept as one file per installation, beside its labels:
 * `clients/<installation>/labels/failure-kinds.json`.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SerialQueue } from "../shared/serial-queue.js";
import type { LabelledRow, Verdict } from "./labels.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";

export interface FailureKind {
  id: string;
  name: string;
  /** What belongs in it, in the person's words, so the next person groups alike. */
  description: string;
  createdBy: string;
  createdAt: string;
}

export interface FailureKindsFile {
  kinds: FailureKind[];
  /** Label id to kind id: which kind a person put each note in. */
  assigned: Record<string, string>;
}

export interface NoteView {
  labelId: string;
  traceId: string;
  question: string;
  verdict: Verdict;
  note: string;
  labeller: string;
  set: string | null;
  kind: string | null;
}

export interface ErrorAnalysis {
  /** Every analysed note, ungrouped first. */
  notes: NoteView[];
  /** Each kind with how many notes it holds, by verdict, most first. */
  kinds: Array<FailureKind & { count: number; byVerdict: Partial<Record<Verdict, number>> }>;
  ungrouped: number;
}

/** "Figure missing!" becomes "figure-missing". */
export function kindId(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "kind"
  );
}

/** The notes worth grouping: a verdict other than "answered fully", with a note. */
export function analysedLabels(labels: LabelledRow[]): LabelledRow[] {
  return labels.filter(
    (label) =>
      label.expected_output.verdict !== "answered_fully" &&
      label.expected_output.note.trim() !== "",
  );
}

export function errorAnalysis(labels: LabelledRow[], file: FailureKindsFile): ErrorAnalysis {
  const known = new Set(file.kinds.map((kind) => kind.id));
  const notes: NoteView[] = analysedLabels(labels).map((label) => {
    const kind = file.assigned[label.id];
    return {
      labelId: label.id,
      traceId: label.metadata.provenance.traceId,
      question: label.input.question,
      verdict: label.expected_output.verdict,
      note: label.expected_output.note,
      labeller: label.metadata.provenance.addedBy,
      set: label.metadata.provenance.set ?? null,
      kind: kind && known.has(kind) ? kind : null,
    };
  });
  notes.sort((a, b) => Number(a.kind !== null) - Number(b.kind !== null));
  const kinds = file.kinds
    .map((kind) => {
      const held = notes.filter((note) => note.kind === kind.id);
      const byVerdict: Partial<Record<Verdict, number>> = {};
      for (const note of held) byVerdict[note.verdict] = (byVerdict[note.verdict] ?? 0) + 1;
      return { ...kind, count: held.length, byVerdict };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { notes, kinds, ungrouped: notes.filter((note) => note.kind === null).length };
}

export class FailureKindStore {
  private readonly serial = new SerialQueue();

  /** EUNOMIA_CLIENT_FILES_DIR moves these files elsewhere (end-to-end runs use a temporary folder). */
  public constructor(
    public readonly clientsDir: string = process.env.EUNOMIA_CLIENT_FILES_DIR?.trim() ||
      CLIENTS_DIR,
  ) {}

  public pathFor(installation: string): string {
    return join(this.clientsDir, installation, "labels", "failure-kinds.json");
  }

  public async read(installation: string): Promise<FailureKindsFile> {
    try {
      return JSON.parse(await readFile(this.pathFor(installation), "utf8")) as FailureKindsFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kinds: [], assigned: {} };
      throw error;
    }
  }

  private async change(
    installation: string,
    edit: (file: FailureKindsFile) => FailureKindsFile,
  ): Promise<FailureKindsFile> {
    return this.serial.run(async () => {
      const next = edit(await this.read(installation));
      const path = this.pathFor(installation);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      return next;
    });
  }

  /** Adds a kind; a name already used is refused, never merged silently. */
  public async create(installation: string, kind: FailureKind): Promise<FailureKind> {
    let clash = false;
    await this.change(installation, (file) => {
      if (file.kinds.some((k) => k.id === kind.id)) {
        clash = true;
        return file;
      }
      return { ...file, kinds: [...file.kinds, kind] };
    });
    if (clash) throw new FailureKindExistsError(kind.id);
    return kind;
  }

  /** Puts a note in a kind, or takes it out (kind null). An unknown kind is refused. */
  public async assign(installation: string, labelId: string, kind: string | null) {
    let unknown = false;
    const file = await this.change(installation, (current) => {
      if (kind !== null && !current.kinds.some((k) => k.id === kind)) {
        unknown = true;
        return current;
      }
      const assigned = { ...current.assigned };
      if (kind === null) delete assigned[labelId];
      else assigned[labelId] = kind;
      return { ...current, assigned };
    });
    if (unknown) throw new UnknownFailureKindError(kind!);
    return file;
  }
}

export class FailureKindExistsError extends Error {
  public constructor(id: string) {
    super(`failure kind ${id} already exists`);
    this.name = "FailureKindExistsError";
  }
}

export class UnknownFailureKindError extends Error {
  public constructor(id: string) {
    super(`no failure kind ${id}`);
    this.name = "UnknownFailureKindError";
  }
}
