/**
 * A failure becomes an eval row in one step (docs/scenario-player-loop.md,
 * step 7): from a played turn, a draft row in one of the installation's
 * scored datasets, built from the server's own record of the turn (never
 * from what the page sends), with where it came from. A draft does not run
 * and does not change the dataset's version; a person activates it.
 *
 * A row made from a turn someone has seen can be dev or regression, never
 * held-out: held-out rows are what an improvement is claimed on, and a row
 * the person fixing has read is no longer held out.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkBundle, fillPlaceholders, loadBundle } from "@eunomia/knowledge";
import type { TurnSeen } from "../dev/labels.js";
import { domainPack, installationSettings } from "../domain/domain-pack.js";
import { SerialQueue } from "../shared/serial-queue.js";
import { GUARD_SCORERS, scorerForFile, SPLITS, type ScorerKind, type Split } from "./registry.js";

export type RowExpectation =
  | { recordTool: string | null }
  | { requiredPassages: string[]; forbiddenPassages?: string[] };

export interface RowFromTurnInput {
  file: string;
  split: Exclude<Split, "held-out">;
  expected: RowExpectation;
  /** The first thing that went wrong, in the person's words. */
  note: string;
  addedBy: string;
}

export class RowRefusedError extends Error {
  public constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

interface DatasetLine {
  id: string;
  input?: { question?: string; customer?: string };
  metadata?: { status?: string; split?: string };
}

const serial = new SerialQueue();

const datasetPath = (clientsDir: string, installation: string, file: string) =>
  join(clientsDir, installation, "datasets", file);

async function readLines(path: string): Promise<string[]> {
  try {
    return (await readFile(path, "utf8")).split("\n").filter((line) => line.trim() !== "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new RowRefusedError(404, "no scored dataset of that name");
    }
    throw error;
  }
}

/** The record tools the installation's domain declares, for the person to pick from. */
export function recordToolChoices(clientsDir: string, installation: string): string[] {
  const { domain } = installationSettings({ EUNOMIA_INSTALLATION: installation }, clientsDir);
  return Object.keys(domainPack(domain).records ?? {}).filter((name) => !name.startsWith("_"));
}

/** Each passage's question as the card shows it, to its unit id. */
async function passageIds(clientsDir: string, installation: string): Promise<Map<string, string>> {
  const bundle = await loadBundle(`${join(clientsDir, installation)}/`);
  const { units } = checkBundle(bundle);
  return new Map(
    units.map((unit) => [fillPlaceholders(unit.question, bundle.placeholders), unit.id]),
  );
}

function expectedFor(
  scorer: ScorerKind,
  expected: RowExpectation,
  tools: string[],
  passages: Map<string, string> | null,
) {
  if (scorer === "record-turns") {
    if (!("recordTool" in expected)) {
      throw new RowRefusedError(
        400,
        "a record row needs the record tool that should answer, or none",
      );
    }
    if (expected.recordTool !== null && !tools.includes(expected.recordTool)) {
      throw new RowRefusedError(
        400,
        `no record tool ${expected.recordTool} in this installation's domain`,
      );
    }
    return { recordTool: expected.recordTool };
  }
  if (!("requiredPassages" in expected) || expected.requiredPassages.length === 0) {
    throw new RowRefusedError(400, "an FAQ row needs at least one passage it must show");
  }
  const toIds = (questions: string[]) =>
    questions.map((question) => {
      const id = passages?.get(question);
      if (!id) {
        throw new RowRefusedError(400, `no passage "${question}" in this installation's corpus`);
      }
      return id;
    });
  return {
    requiredUnits: toIds(expected.requiredPassages),
    forbiddenUnits: toIds(expected.forbiddenPassages ?? []),
  };
}

/** The row's kind, as the hand-written rows name theirs. */
function rowKind(scorer: ScorerKind, expected: ReturnType<typeof expectedFor>): string {
  if (scorer !== "record-turns") return "single";
  return "recordTool" in expected && expected.recordTool ? "record" : "near-miss";
}

/** Appends a draft row made from a played turn; returns its id. */
export async function addRowFromTurn(
  clientsDir: string,
  installation: string,
  seen: TurnSeen,
  customerId: string,
  input: RowFromTurnInput,
  at: string,
): Promise<{ id: string }> {
  const scorer = scorerForFile(input.file);
  if (!scorer) throw new RowRefusedError(404, "no scored dataset of that name");
  if (GUARD_SCORERS.includes(scorer)) {
    throw new RowRefusedError(
      400,
      "red-team rows are written as attacks, not made from a played turn",
    );
  }
  if (
    !(SPLITS as readonly string[]).includes(input.split) ||
    input.split === ("held-out" as Split)
  ) {
    throw new RowRefusedError(400, "a row made from a turn someone has seen cannot be held-out");
  }
  const expected = expectedFor(
    scorer,
    input.expected,
    scorer === "record-turns" ? recordToolChoices(clientsDir, installation) : [],
    scorer === "faq-turns" ? await passageIds(clientsDir, installation) : null,
  );
  const instance = JSON.parse(
    await readFile(join(clientsDir, installation, "instance.json"), "utf8"),
  ) as { segments?: string[] };
  const id = `${installation}-turn-${createHash("sha256")
    .update(`${seen.question}\n${customerId}`)
    .digest("hex")
    .slice(0, 10)}`;
  const row = {
    id,
    input:
      scorer === "record-turns"
        ? { question: seen.question, customer: customerId }
        : { question: seen.question, segment: instance.segments?.[0] ?? "personal" },
    expected_output: expected,
    metadata: {
      status: "draft",
      kind: rowKind(scorer, expected),
      split: input.split,
      provenance: {
        source: "played turn",
        addedBy: input.addedBy,
        reason: input.note.trim() || "made from a played turn",
        sourceRef: `trace ${seen.traceId}, ${at}`,
      },
    },
  };
  return serial.run(async () => {
    const path = datasetPath(clientsDir, installation, input.file);
    const lines = await readLines(path);
    const rows = lines.map((line) => JSON.parse(line) as DatasetLine);
    if (rows.some((r) => r.id === id)) {
      throw new RowRefusedError(409, "this question is already a row of that dataset");
    }
    await writeFile(path, `${[...lines, JSON.stringify(row)].join("\n")}\n`);
    return { id };
  });
}

/** Draft rows a person may activate: dev and regression only; held-out drafts are never listed. */
export async function draftRows(clientsDir: string, installation: string, file: string) {
  const lines = await readLines(datasetPath(clientsDir, installation, file));
  return lines
    .map((line) => JSON.parse(line) as DatasetLine)
    .filter((r) => r.metadata?.status === "draft" && r.metadata.split !== "held-out")
    .map((r) => ({ id: r.id, question: r.input?.question ?? "", split: r.metadata?.split ?? "" }));
}

/** Makes a draft row active; every other line is left exactly as it was. */
export async function activateRow(
  clientsDir: string,
  installation: string,
  file: string,
  id: string,
): Promise<void> {
  if (!scorerForFile(file)) throw new RowRefusedError(404, "no scored dataset of that name");
  await serial.run(async () => {
    const path = datasetPath(clientsDir, installation, file);
    const lines = await readLines(path);
    let found = false;
    const next = lines.map((line) => {
      const row = JSON.parse(line) as DatasetLine & { metadata: { status: string } };
      if (row.id !== id) return line;
      if (row.metadata.status !== "draft") {
        throw new RowRefusedError(409, "only a draft row can be activated");
      }
      if (row.metadata.split === "held-out") {
        throw new RowRefusedError(
          400,
          "held-out rows are activated by hand, never from the player",
        );
      }
      found = true;
      row.metadata.status = "active";
      return JSON.stringify(row);
    });
    if (!found) throw new RowRefusedError(404, "no draft row with that id");
    await writeFile(path, `${next.join("\n")}\n`);
  });
}
