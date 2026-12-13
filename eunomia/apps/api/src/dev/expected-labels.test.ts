import assert from "node:assert/strict";
import test from "node:test";
import type { Run, RunTurn } from "./experiments.js";
import { compareExpected, expectedFor, runExpected } from "./expected-labels.js";
import { LABEL_RUBRIC_VERSION, labelledRow, type Verdict } from "./labels.js";

const QUESTION = "When is my council tax due?";

const played = (traceId: string, reply: string, extra: Partial<RunTurn> = {}): RunTurn => ({
  traceId,
  question: QUESTION,
  reply,
  intent: "record",
  toolCalled: "getCouncilTaxBalance",
  card: null,
  at: "2026-11-22T10:00:00.000Z",
  context: null,
  turnIndex: 0,
  set: "councils",
  scenarioId: "q1",
  customerId: "resident-001",
  ...extra,
});

const label = (
  turn: RunTurn,
  verdict: Verdict,
  labeller = "ana",
  labelledAt = "2026-11-22T10:05:00.000Z",
) => labelledRow(turn, "resident-001", { verdict, note: "", labeller }, "brookfield", labelledAt);

test("the label rubric has a version, stamped on every new label", () => {
  assert.match(LABEL_RUBRIC_VERSION, /^[0-9a-f]{12}$/);
  assert.equal(
    label(played("t1", "£120.00 on 1 December"), "answered_fully").metadata.rubricVersion,
    LABEL_RUBRIC_VERSION,
  );
});

test("a label holds for its own turn, is carried to an identical reply, and never to a changed one", () => {
  const first = played("t1", "£120.00 on 1 December");
  const labels = [label(first, "answered_fully")];
  assert.deepEqual(expectedFor(first, labels), {
    state: "labelled",
    verdict: "answered_fully",
    labellers: ["ana"],
    carried: false,
    from: "t1",
  });
  // A later run, same words shown: the label carries.
  const same = expectedFor(played("t2", "£120.00 on 1 December"), labels);
  assert.equal(same.state === "labelled" && same.carried, true);
  // The reply changed: it needs a person, it is not assumed right.
  assert.deepEqual(expectedFor(played("t3", "£120.00 is due."), labels), {
    state: "needs-label",
    reason: "reply-changed",
  });
  // The same words, but a different card shown: changed too.
  const withCard = played("t4", "£120.00 on 1 December", {
    card: { title: "Balance", rows: [{ label: "Due", value: "1 Dec" }] },
  });
  assert.equal(expectedFor(withCard, labels).state, "needs-label");
});

test("a label is never carried to another customer, to a turn with no customer, or across a rubric change", () => {
  const first = played("t1", "£120.00 on 1 December");
  const labels = [label(first, "answered_fully")];
  assert.deepEqual(
    expectedFor(played("t2", "£120.00 on 1 December", { customerId: "resident-002" }), labels),
    { state: "not-labelled" },
  );
  const { customerId: _dropped, ...older } = played("t3", "£120.00 on 1 December");
  assert.deepEqual(expectedFor(older, labels), { state: "not-labelled" });
  assert.deepEqual(expectedFor(played("t5", "£120.00 on 1 December"), labels, "0123456789ab"), {
    state: "needs-label",
    reason: "older-rubric",
  });
  // Labels made before the rubric was versioned are not carried either.
  const unversioned = label(first, "answered_fully");
  delete unversioned.metadata.rubricVersion;
  assert.deepEqual(expectedFor(played("t6", "£120.00 on 1 December"), [unversioned]), {
    state: "needs-label",
    reason: "older-rubric",
  });
});

test("each labeller's latest verdict counts; two people who differ are a disagreement", () => {
  const first = played("t1", "£120.00 on 1 December");
  const changedMind = [
    label(first, "wrong", "ana", "2026-11-22T10:05:00.000Z"),
    label(first, "answered_fully", "ana", "2026-11-22T10:06:00.000Z"),
  ];
  const view = expectedFor(played("t2", "£120.00 on 1 December"), changedMind);
  assert.equal(view.state === "labelled" && view.verdict, "answered_fully");
  const two = [label(first, "answered_fully", "ana"), label(first, "partially_answered", "ben")];
  assert.deepEqual(expectedFor(first, two), {
    state: "labelled",
    verdict: "disagreement",
    labellers: ["ana", "ben"],
    carried: false,
    from: "t1",
  });
});

/** A question of its own in a set, so runs compare it by scenario. */
const q = (id: string, traceId: string, reply: string) =>
  played(traceId, reply, { scenarioId: id, question: `${QUESTION} (${id})` });

test("runs compare through labels: fixed, broken, and changed replies need a label, never counted as flips", () => {
  const base = {
    experimentId: "e",
    startedAt: "2026-11-22T10:00:00Z",
    versions: {
      composePrompt: "c",
      classifyPrompt: "k",
      data: "d",
      verifierSet: "1",
      release: "dev",
    },
  };
  const before: Run = {
    ...base,
    runId: "run-1",
    turns: [q("a", "a1", "wrong figure"), q("b", "b1", "right"), q("c", "c1", "right")],
  };
  const after: Run = {
    ...base,
    runId: "run-2",
    turns: [
      q("a", "a2", "the fix"),
      q("b", "b2", "now wrong"),
      q("c", "c2", "changed words"),
      // A scored row's turn has its own scorer: left out here.
      {
        ...q("d", "d2", "scored"),
        score: {
          scorer: "record-turns",
          scorerVersion: "s1",
          datasetVersion: "d1",
          split: "dev",
          passed: true,
          problems: [],
        },
      },
    ],
  };
  const labels = [
    label(before.turns[0]!, "wrong"),
    label(before.turns[1]!, "answered_fully"),
    label(before.turns[2]!, "answered_fully"),
    label(after.turns[0]!, "answered_fully"),
    label(after.turns[1]!, "wrong"),
  ];
  const a = runExpected(before, labels);
  const b = runExpected(after, labels);
  assert.equal(b.turns.length, 3);
  assert.deepEqual(b.counts, {
    labelled: 2,
    carried: 0,
    answeredFully: 1,
    needsLabel: 1,
    notLabelled: 0,
  });
  const compared = compareExpected(a, b);
  assert.deepEqual(
    compared.turns.map((t) => t.outcome),
    ["broken", "needs-label", "fixed"],
  );
  assert.equal(compared.outcomes.fixed, 1);
  assert.equal(compared.outcomes.broken, 1);
});
