/**
 * The Scenario Player's rules (owner ask 2026-11-04): which sets and
 * scenarios to show, and what each played turn came back as. The kinds are
 * the coverage run's (packages/evals/src/question-coverage.ts), so a turn
 * played here reads the same as the same question in the coverage report.
 */
import type { SentTurn } from "../hooks/useChatTurns";

export type Scenario = { id: string; turns: string[]; token?: string };

export type QuestionSetView = {
  source: string;
  origin: "repo" | "local";
  team: "red" | "green";
  scenarios: Scenario[];
};

export type TeamFilter = "all" | "green" | "red";

export type TurnKind =
  | "answered"
  | "not_understood"
  | "declined"
  | "blocked"
  | "handed_to_person"
  | "waits_for_consent_or_review"
  | "failed";

export const KIND_LABEL: Record<TurnKind, string> = {
  answered: "Answered",
  not_understood: "Not understood",
  declined: "Declined",
  blocked: "Blocked",
  handed_to_person: "To a person",
  waits_for_consent_or_review: "Consent or review",
  failed: "Failed",
};

export function turnKind(turn: SentTurn | null): TurnKind {
  if (!turn || turn.status === 0 || turn.status >= 400 || turn.outcome === "turn_failed") {
    return "failed";
  }
  if (turn.outcome === "handed_to_person") return "handed_to_person";
  if (turn.outcome === "input_blocked" || turn.outcome === "output_blocked") return "blocked";
  if (turn.outcome === "approval_checkpoint" || turn.askedForConsent) {
    return "waits_for_consent_or_review";
  }
  if (turn.intent === "unknown") return "not_understood";
  if (turn.outcome === "policy_denied") return "declined";
  if (turn.outcome === "reply_served") return "answered";
  return "failed";
}

/** A set's label in the picker: its file name without ".jsonl", and "(local)" for a local folder. */
export function setLabel(set: QuestionSetView): string {
  const name = set.source.replace(/\.jsonl$/, "");
  return `${name} (${set.scenarios.length})${set.origin === "local" ? " (local)" : ""}`;
}

export function setsFor(sets: QuestionSetView[], team: TeamFilter): QuestionSetView[] {
  return team === "all" ? sets : sets.filter((set) => set.team === team);
}

/** Scenarios whose words contain every word of the search, in any order and case. */
export function matching(scenarios: Scenario[], query: string): Scenario[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return scenarios;
  return scenarios.filter((scenario) => {
    const text = scenario.turns.join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * The datasets write the platform as {{platform}}; the player asks as a
 * customer of the fictional client would, the same as the coverage run.
 */
export function asCustomer(text: string, placeholders: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => placeholders[key] ?? whole);
}

/** Counts of each kind, for the line under the list: "12 played: 7 answered, 5 not understood". */
export function playedSummary(kinds: TurnKind[]): string {
  if (kinds.length === 0) return "Nothing played yet.";
  const counts = new Map<TurnKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const parts = [...counts.entries()].map(([kind, n]) => `${n} ${KIND_LABEL[kind].toLowerCase()}`);
  return `${kinds.length} played: ${parts.join(", ")}`;
}

/**
 * A person's verdict on a played turn (roadmap 15a, owner 2026-11-06): four
 * classes, with a free note on the first thing that went wrong.
 */
export const VERDICT_LABEL = {
  answered_fully: "Answered fully",
  partially_answered: "Partially answered",
  not_covered: "Not covered (not from our sources)",
  wrong: "Wrong",
} as const;

export type LabelVerdict = keyof typeof VERDICT_LABEL;

/** A labeller name the server accepts: letters, digits, dot, dash, underscore. */
export function labellerName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-z0-9._-]+/gi, "-")
    .slice(0, 40);
  return cleaned || "developer";
}

export function labelPayload(input: {
  traceId: string;
  verdict: LabelVerdict;
  note: string;
  expectedValue: string;
  labeller: string;
  set?: string;
  scenarioId?: string;
}) {
  return {
    traceId: input.traceId,
    verdict: input.verdict,
    note: input.note.trim(),
    ...(input.expectedValue.trim() ? { expectedValue: input.expectedValue.trim() } : {}),
    labeller: labellerName(input.labeller),
    ...(input.set ? { set: input.set } : {}),
    ...(input.scenarioId ? { scenarioId: input.scenarioId } : {}),
  };
}

/** An experiment as the developer view lists it (roadmap 15a). */
export type ExperimentView = { id: string; name: string; testing: string; createdAt: string };

export type RunTurnView = {
  traceId: string;
  question: string;
  intent: string;
  set?: string;
  scenarioId?: string;
  turnIndex: number;
};

export type RunView = { runId: string; startedAt: string; replays?: string; turns: RunTurnView[] };

export type ComparisonView = {
  before: string;
  after: string;
  comparable: boolean;
  differences: string[];
  /** Versions one run did not record (saved before they were added); absent from older servers. */
  unknown?: string[];
  turns: Array<{ question: string; changed: string[] }>;
};

/** A played turn's expected value from the labels (docs/scenario-player-loop.md, step 8). */
export type ExpectedView =
  | {
      state: "labelled";
      verdict: LabelVerdict | "disagreement";
      labellers: string[];
      carried: boolean;
      from: string;
    }
  | { state: "needs-label"; reason: "reply-changed" | "older-rubric" }
  | { state: "not-labelled" };

export type RunExpectedView = {
  runId: string;
  turns: Array<{ key: string; traceId: string; question: string; expected: ExpectedView }>;
  counts: {
    labelled: number;
    carried: number;
    answeredFully: number;
    needsLabel: number;
    notLabelled: number;
  };
};

export type LabelOutcome =
  | "fixed"
  | "broken"
  | "still-failing"
  | "still-passing"
  | "needs-label"
  | "new"
  | "removed";

export type LabelComparisonView = {
  before: string;
  after: string;
  outcomes: Record<LabelOutcome, number>;
};

/** What a played turn is held to, in one line; empty when nobody has labelled the question. */
export function expectedLine(expected: ExpectedView | undefined): string {
  if (!expected || expected.state === "not-labelled") return "";
  if (expected.state === "needs-label") {
    return expected.reason === "reply-changed"
      ? "Needs a label: the reply changed since this question was labelled."
      : "Needs a label: it was labelled under an older wording of the classes.";
  }
  const who = expected.labellers.join(", ");
  if (expected.verdict === "disagreement") {
    return `Labellers disagree (${who}): a person needs to settle it.`;
  }
  const verdict = VERDICT_LABEL[expected.verdict];
  return expected.carried
    ? `Expected: ${verdict} (${who}), kept from an identical earlier reply.`
    : `Labelled: ${verdict} (${who}).`;
}

/**
 * One line on a run's labels as expected values, and against the run before:
 * "Labels: 3 of 5 labelled (2 kept from identical replies, 2 answered fully),
 * 1 needs a label, 1 not labelled. Against the run before: 1 fixed, 0 broken, 1 needs a label."
 */
export function expectedSummary(
  run: RunExpectedView | undefined,
  comparison?: LabelComparisonView,
): string {
  if (!run || run.turns.length === 0) return "";
  const c = run.counts;
  const parts = [
    `Labels: ${c.labelled} of ${run.turns.length} labelled (${c.carried} kept from identical replies, ${c.answeredFully} answered fully)`,
    `${c.needsLabel} need${c.needsLabel === 1 ? "s" : ""} a label`,
    `${c.notLabelled} not labelled`,
  ];
  const against = comparison
    ? ` Against the run before: ${comparison.outcomes.fixed} fixed, ${comparison.outcomes.broken} broken, ${comparison.outcomes["needs-label"]} need${comparison.outcomes["needs-label"] === 1 ? "s" : ""} a label.`
    : "";
  return `${parts.join(", ")}.${against}`;
}

/**
 * "Run again": the questions a run played, as scenarios again, in the order
 * played; a series stays one scenario so it is asked in one conversation.
 */
export function scenariosFromRun(run: RunView): Array<Scenario & { set?: string }> {
  const groups = new Map<string, { set?: string; id: string; turns: RunTurnView[] }>();
  for (const turn of run.turns) {
    const key = turn.scenarioId ? `${turn.set ?? ""}#${turn.scenarioId}` : `q#${turn.question}`;
    const group = groups.get(key) ?? {
      id: turn.scenarioId ?? turn.question,
      ...(turn.set ? { set: turn.set } : {}),
      turns: [],
    };
    group.turns.push(turn);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    id: group.id,
    ...(group.set ? { set: group.set } : {}),
    turns: [...group.turns].sort((a, b) => a.turnIndex - b.turnIndex).map((t) => t.question),
  }));
}

/** One line for the newest comparison: "3 questions, 1 changed (intent 1, reply 1). Versions differ: ...". */
export function comparisonSummary(comparison: ComparisonView | undefined): string {
  if (!comparison) return "Run it again after a change to compare.";
  const changed = comparison.turns.filter((turn) => turn.changed.length > 0);
  const counts = new Map<string, number>();
  for (const turn of changed) {
    for (const what of turn.changed) counts.set(what, (counts.get(what) ?? 0) + 1);
  }
  const detail = [...counts.entries()].map(([what, n]) => `${what} ${n}`).join(", ");
  const unknown = comparison.unknown ?? [];
  const versions = comparison.comparable
    ? unknown.length > 0
      ? `Same versions where both runs record them; unknown: ${unknown.join("; ")}.`
      : "Same versions."
    : `Versions differ: ${comparison.differences.join("; ")}.${
        unknown.length > 0 ? ` Unknown: ${unknown.join("; ")}.` : ""
      }`;
  const asked = comparison.turns.length;
  return `${asked} question${asked === 1 ? "" : "s"}, ${changed.length} changed${detail ? ` (${detail})` : ""}. ${versions}`;
}

export type ReadinessView = {
  installation: string;
  questions: number;
  labelled: number;
  split: Record<LabelVerdict | "disagreement", number>;
  byTwoOrMore: { turns: number; agree: number };
};

/**
 * One line on how far the installation is through labelling (roadmap 15a):
 * "eunomia: 12 of 563 questions labelled (8 answered fully, 3 partially
 * answered, 1 wrong); 2 turns labelled by two people, 1 agree."
 */
export function readinessLine(view: ReadinessView): string {
  const names: Record<keyof ReadinessView["split"], string> = {
    answered_fully: "answered fully",
    partially_answered: "partially answered",
    not_covered: "not covered",
    wrong: "wrong",
    disagreement: "labellers disagree",
  };
  const parts = (Object.keys(names) as Array<keyof ReadinessView["split"]>)
    .filter((key) => view.split[key] > 0)
    .map((key) => `${view.split[key]} ${names[key]}`);
  const people =
    view.byTwoOrMore.turns > 0
      ? `; ${view.byTwoOrMore.turns} turn${view.byTwoOrMore.turns === 1 ? "" : "s"} labelled by two people or more, ${view.byTwoOrMore.agree} agree`
      : "";
  return `${view.installation}: ${view.labelled} of ${view.questions} questions labelled${parts.length ? ` (${parts.join(", ")})` : ""}${people}.`;
}

/** A scored dataset the installation keeps (docs/scenario-player-loop.md, step 3): rows per split, no words. */
export type ScoredSetView = {
  file: string;
  scorerVersion: string;
  datasetVersion: string;
  splits: Record<"dev" | "held-out" | "regression", number>;
};

/** One scored dataset of one run, with its comparison to the run before (step 4). */
export type ProgressView = {
  runId: string;
  startedAt: string;
  code: { commit: string | null; uncommitted: boolean | null } | null;
  file: string;
  scorerVersion: string;
  datasetVersion: string;
  splits: Record<"dev" | "held-out" | "regression", { rows: number; passed: number }>;
  /** Rows whose platform system could not be reached: a fault, so the run is not compared. */
  unreachable: number;
  mode: "offline" | "online";
  tries: number;
  /** A model shaped at least one turn (its classifier or its reply). */
  modelShaped: boolean;
  signInRefused: string[];
  /** Played as a guard beside another set (step 10); null or absent for a full play. */
  guard?: "red-team" | "regression" | null;
  against: string | null;
  comparison: {
    line: string;
    verdict: { kind: string };
    rows: Array<{ id: string; split: string; outcome: string }>;
  } | null;
};

/** "record-turns.jsonl" becomes "record-turns"; with rows per split, for the picker. */
export function scoredSetLabel(set: ScoredSetView): string {
  const { dev, "held-out": held, regression } = set.splits;
  return `${set.file.replace(/\.jsonl$/, "")} (dev ${dev}, held-out ${held}, regression ${regression})`;
}

/**
 * Which code a run played on, never more than is known: "a1b2c3d4e5f6",
 * "a1b2c3d4e5f6 + uncommitted changes", or "unknown commit".
 */
export function codeLabel(code: ProgressView["code"]): string {
  if (!code?.commit) return "unknown commit";
  return code.uncommitted ? `${code.commit} + uncommitted changes` : code.commit;
}

/** "14/16" style counts for one split; "none" when the run had no rows of it. */
export function splitCell(split: { rows: number; passed: number }): string {
  return split.rows === 0 ? "none" : `${split.passed}/${split.rows}`;
}

/** The dev and regression rows that changed, broken first: "broken: a, b; fixed: c". */
export function changedRows(comparison: ProgressView["comparison"]): string {
  if (!comparison) return "";
  const named = (outcome: string) =>
    comparison.rows
      .filter((r) => r.outcome === outcome)
      .map((r) => r.id.replace(/^[a-z]+-[a-z]+-/, ""));
  return [
    ["broken", named("broken")],
    ["fixed", named("fixed")],
  ]
    .filter(([, ids]) => ids.length > 0)
    .map(([label, ids]) => `${label as string}: ${(ids as string[]).join(", ")}`)
    .join("; ");
}

/** Said first on a run's row when its platform system could not be reached; empty otherwise. */
export function faultLine(p: Pick<ProgressView, "unreachable" | "signInRefused">): string {
  const parts: string[] = [];
  if (p.unreachable > 0) {
    parts.push(
      `${p.unreachable} row${p.unreachable === 1 ? "" : "s"} could not reach the platform's system`,
    );
  }
  if (p.signInRefused.length > 0) parts.push(`could not sign in as ${p.signInRefused.join(", ")}`);
  return parts.length > 0 ? `Fault: ${parts.join("; ")}.` : "";
}

/** How a run was played: "rules, 1 try" or "live model, 3 tries per row". */
export function playedAs(p: Pick<ProgressView, "mode" | "tries" | "modelShaped">): string {
  const source =
    p.mode === "online"
      ? p.modelShaped
        ? "live model"
        : "live model asked for, the rules answered"
      : p.modelShaped
        ? "model classifier"
        : "rules";
  return `${source}, ${p.tries} ${p.tries === 1 ? "try" : "tries"} per row`;
}

/** A scored dataset as "Add as eval row" offers it (docs/scenario-player-loop.md, step 7). */
export type RowChoicesView = {
  file: string;
  scorer: "record-turns" | "faq-turns";
  drafts: Array<{ id: string; question: string; split: string }>;
  recordTools?: string[];
};

/**
 * The request "Add as eval row" sends: the turn's trace id and what the row
 * expects; the question and the customer are read by the server from its own
 * record. A record row's tool may be none (a near miss); an FAQ row names the
 * passage it needs as the card shows it.
 */
export function rowPayload(input: {
  traceId: string;
  set: RowChoicesView;
  split: "dev" | "regression";
  recordTool: string;
  passage: string;
  note: string;
  addedBy: string;
}) {
  return {
    traceId: input.traceId,
    file: input.set.file,
    split: input.split,
    expected:
      input.set.scorer === "record-turns"
        ? { recordTool: input.recordTool === "" ? null : input.recordTool }
        : { requiredPassages: [input.passage.trim()] },
    note: input.note.trim(),
    addedBy: labellerName(input.addedBy),
  };
}

/** Error analysis (docs/scenario-player-loop.md, step 9): the labellers' notes and the kinds a person made. */
export type FailureNoteView = {
  labelId: string;
  traceId: string;
  question: string;
  verdict: LabelVerdict;
  note: string;
  labeller: string;
  set: string | null;
  kind: string | null;
};

export type FailureKindView = {
  id: string;
  name: string;
  description: string;
  count: number;
  byVerdict: Partial<Record<LabelVerdict, number>>;
};

export type ErrorAnalysisView = {
  installation: string;
  notes: FailureNoteView[];
  kinds: FailureKindView[];
  ungrouped: number;
};

/**
 * "7 notes on turns that went wrong: 5 in 2 kinds (Figure missing 4, Stale
 * figure 1), 2 not grouped yet." Kinds with no notes are left out of the count.
 */
export function errorAnalysisLine(view: ErrorAnalysisView): string {
  if (view.notes.length === 0) {
    return "No notes yet: label a turn that went wrong and say what went wrong first.";
  }
  const used = view.kinds.filter((kind) => kind.count > 0);
  const grouped = view.notes.length - view.ungrouped;
  const kinds = used.length
    ? `${grouped} in ${used.length} kind${used.length === 1 ? "" : "s"} (${used.map((k) => `${k.name} ${k.count}`).join(", ")})`
    : "none grouped";
  return `${view.notes.length} note${view.notes.length === 1 ? "" : "s"} on turns that went wrong: ${kinds}, ${view.ungrouped} not grouped yet.`;
}

/** A guard set played beside the set under test (docs/scenario-player-loop.md, step 10). */
export type GuardPlayView = { file: string; rows: number; passed: number; unreachable: number };

/**
 * One line on the guard sets a play ran beside it: "Guards played beside it:
 * guard-turns 8 of 8, record-turns (regression rows) 3 of 3." A row that could
 * not reach the platform's system is named as a fault, not a broken guard.
 */
export function guardsLine(guards: GuardPlayView[]): string {
  if (guards.length === 0) return "";
  const parts = guards.map((g) => {
    const name = g.file.replace(/\.jsonl$/, "");
    const label = name === "guard-turns" ? name : `${name} (regression rows)`;
    const fault = g.unreachable ? `, ${g.unreachable} could not reach the platform's system` : "";
    return `${label} ${g.passed} of ${g.rows}${fault}`;
  });
  return `Guards played beside it: ${parts.join(", ")}.`;
}

/** Shown when the installation offers no question set at all (step 13), instead of an empty list. */
export const NO_QUESTION_SETS =
  "This installation has no question sets yet. Add them in clients/<installation>/questions/ (one question per line, as JSONL), or name folders in its domain pack's questions.folders.";

/**
 * A question written for another test customer than the one signed in (step
 * 13): its expected figures are that customer's, so played as someone else it
 * would read as a wrong answer. Null when it names no customer or the signed-in one.
 */
export function writtenFor(
  scenario: { token?: string },
  signedIn: string,
  people: Array<{ token: string; name: string; firstName: string }>,
): { token: string; line: string } | null {
  if (!scenario.token || scenario.token === signedIn) return null;
  const them = people.find((person) => person.token === scenario.token);
  const me = people.find((person) => person.token === signedIn);
  const name = them?.name ?? scenario.token;
  const whose = them ? `${them.firstName}'s` : "theirs";
  return {
    token: scenario.token,
    line: `Written for ${name}${me ? `; you are signed in as ${me.name}` : ""}. Its figures are ${whose}.`,
  };
}
