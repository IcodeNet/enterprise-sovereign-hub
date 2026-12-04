/**
 * Labels as expected values (docs/scenario-player-loop.md, step 8). For a
 * question no scored row covers, a person's label is what the next run is
 * held to, but only for the exact answer it judged:
 *
 * - A later turn with the same question, played as the same customer, that
 *   showed exactly the same reply and card keeps the label ("carried").
 * - A changed reply is "needs a label", never assumed right or wrong: the
 *   label judged words the customer is no longer shown.
 * - A label given against an older rubric (the class wording changed) is not
 *   carried either: it judged against different words.
 * - A question nobody has labelled is "not labelled".
 *
 * Runs are then compared through these verdicts, as scored rows are (step 5):
 * a turn passes when its verdict is "answered fully". A turn that needs a
 * label in either run, or whose labellers disagree, is counted as needing a
 * label, never as fixed or broken.
 */
import { turnKey, type Run, type RunTurn } from "./experiments.js";
import { LABEL_RUBRIC_VERSION, type LabelledRow, type Verdict } from "./labels.js";

export type Expected =
  | {
      state: "labelled";
      /** The labellers' verdict, or "disagreement" when they differ. */
      verdict: Verdict | "disagreement";
      labellers: string[];
      /** False when the label is on this very turn; true when carried from an identical earlier reply. */
      carried: boolean;
      /** The labelled turn the verdict came from (the latest, when several). */
      from: string;
    }
  | { state: "needs-label"; reason: "reply-changed" | "older-rubric" }
  | { state: "not-labelled" };

/** What the customer was shown: the reply and the card, as one comparable string. */
const shown = (turn: { reply: string; card: unknown }) =>
  JSON.stringify([turn.reply, turn.card ?? null]);

/**
 * The expected value for one played turn, from the installation's labels.
 * A turn without the customer it was played as (runs before 2026-11-22)
 * matches no label: the same words can be right for one customer and wrong
 * for another.
 */
export function expectedFor(
  turn: RunTurn,
  labels: LabelledRow[],
  rubricVersion: string = LABEL_RUBRIC_VERSION,
): Expected {
  if (!turn.customerId) return { state: "not-labelled" };
  const same = labels.filter(
    (label) => label.input.question === turn.question && label.input.customerId === turn.customerId,
  );
  if (same.length === 0) return { state: "not-labelled" };
  const identical = same.filter((label) => shown(label.observed) === shown(turn));
  if (identical.length === 0) return { state: "needs-label", reason: "reply-changed" };
  const current = identical.filter((label) => label.metadata.rubricVersion === rubricVersion);
  if (current.length === 0) return { state: "needs-label", reason: "older-rubric" };
  // Each labeller's latest verdict on this exact answer.
  const latest = new Map<string, LabelledRow>();
  for (const label of current) {
    const who = label.metadata.provenance.addedBy;
    const seen = latest.get(who);
    if (!seen || seen.metadata.provenance.labelledAt < label.metadata.provenance.labelledAt) {
      latest.set(who, label);
    }
  }
  const rows = [...latest.values()];
  const verdicts = new Set(rows.map((label) => label.expected_output.verdict));
  const newest = rows.reduce((a, b) =>
    a.metadata.provenance.labelledAt >= b.metadata.provenance.labelledAt ? a : b,
  );
  const own = rows.find((label) => label.metadata.provenance.traceId === turn.traceId);
  return {
    state: "labelled",
    verdict: verdicts.size === 1 ? [...verdicts][0]! : "disagreement",
    labellers: [...latest.keys()].sort(),
    carried: !own,
    from: (own ?? newest).metadata.provenance.traceId,
  };
}

export interface RunExpected {
  runId: string;
  /** Each played question-set turn (scored rows have their own scorer and are left out). */
  turns: Array<{ key: string; traceId: string; question: string; expected: Expected }>;
  counts: {
    labelled: number;
    carried: number;
    answeredFully: number;
    needsLabel: number;
    notLabelled: number;
  };
}

export function runExpected(run: Run, labels: LabelledRow[]): RunExpected {
  const turns = run.turns
    .filter((turn) => !turn.score)
    .map((turn) => ({
      key: turnKey(turn),
      traceId: turn.traceId,
      question: turn.question,
      expected: expectedFor(turn, labels),
    }));
  const labelled = turns.filter((t) => t.expected.state === "labelled");
  return {
    runId: run.runId,
    turns,
    counts: {
      labelled: labelled.length,
      carried: labelled.filter((t) => t.expected.state === "labelled" && t.expected.carried).length,
      answeredFully: labelled.filter(
        (t) => t.expected.state === "labelled" && t.expected.verdict === "answered_fully",
      ).length,
      needsLabel: turns.filter((t) => t.expected.state === "needs-label").length,
      notLabelled: turns.filter((t) => t.expected.state === "not-labelled").length,
    },
  };
}

export type LabelOutcome =
  | "fixed"
  | "broken"
  | "still-failing"
  | "still-passing"
  | "needs-label"
  | "new"
  | "removed";

export interface LabelComparison {
  before: string;
  after: string;
  outcomes: Record<LabelOutcome, number>;
  /** Broken first, then needs a label, then fixed. */
  turns: Array<{ key: string; question: string; outcome: LabelOutcome }>;
}

const passed = (expected: Expected): boolean | null =>
  expected.state === "labelled" && expected.verdict !== "disagreement"
    ? expected.verdict === "answered_fully"
    : null;

/** Two runs' question-set turns compared through their labels, turn by turn. */
export function compareExpected(before: RunExpected, after: RunExpected): LabelComparison {
  const earlier = new Map(before.turns.map((t) => [t.key, t]));
  const later = new Map(after.turns.map((t) => [t.key, t]));
  const outcomes: Record<LabelOutcome, number> = {
    fixed: 0,
    broken: 0,
    "still-failing": 0,
    "still-passing": 0,
    "needs-label": 0,
    new: 0,
    removed: 0,
  };
  const turns: LabelComparison["turns"] = [];
  for (const key of new Set([...earlier.keys(), ...later.keys()])) {
    const a = earlier.get(key);
    const b = later.get(key);
    let outcome: LabelOutcome;
    if (!a) outcome = "new";
    else if (!b) outcome = "removed";
    else {
      const pa = passed(a.expected);
      const pb = passed(b.expected);
      if (pa === null || pb === null) outcome = "needs-label";
      else if (pa && pb) outcome = "still-passing";
      else if (!pa && !pb) outcome = "still-failing";
      else outcome = pb ? "fixed" : "broken";
    }
    outcomes[outcome] += 1;
    turns.push({ key, question: (b ?? a)!.question, outcome });
  }
  const order: LabelOutcome[] = [
    "broken",
    "needs-label",
    "fixed",
    "still-failing",
    "new",
    "removed",
    "still-passing",
  ];
  turns.sort((x, y) => order.indexOf(x.outcome) - order.indexOf(y.outcome));
  return { before: before.runId, after: after.runId, outcomes, turns };
}
