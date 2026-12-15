import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationLine,
  conversationsShown,
  handoffLine,
  recordTime,
  unavailableNotice,
  versionLine,
  type CustomerRecord,
} from "./customer-record";
import type { RecordGoal } from "./goals-feature";

const goal: RecordGoal = {
  goalId: "g-1",
  version: 1,
  source: "stated",
  validFrom: "2026-11-01T10:00:00Z",
  validTo: "2026-11-02T10:00:00Z",
  endedBy: "changed",
};

const record: CustomerRecord = {
  customerId: "customer-001",
  goal: { current: null, versions: [] },
  conversations: [],
  conversationCount: 0,
  handoffs: [],
  unavailable: [],
};

test("times read the same for every developer, whatever their time zone", () => {
  assert.equal(recordTime("2026-11-03T09:05:00Z"), "3 Nov 2026, 09:05");
  assert.equal(recordTime("not a date"), "not a date");
});

test("a goal version says when it was in force, how it ended, and where it came from", () => {
  const summary = "A home deposit: £30,000 by June 2028";
  assert.equal(
    versionLine(goal, summary),
    "v1, 1 Nov 2026, 10:00 to 2 Nov 2026, 10:00, changed: A home deposit: £30,000 by June 2028",
  );
  assert.equal(
    versionLine(
      { ...goal, version: 2, validTo: null, endedBy: null, source: "confirmed" },
      summary,
    ),
    "v2, in force since 1 Nov 2026, 10:00, confirmed from a chat suggestion: A home deposit: £30,000 by June 2028",
  );
});

test("without the domain's summary a goal version stops at its dates", () => {
  assert.equal(versionLine(goal), "v1, 1 Nov 2026, 10:00 to 2 Nov 2026, 10:00, changed");
});

test("a conversation is named by its newest turn, and a handoff by its reference", () => {
  const turn = {
    turnNumber: 1,
    at: "2026-11-03T09:05:00Z",
    traceId: "t",
    userMessage: "hi",
    reply: "ok",
    intent: "balance",
    toolCalled: null,
  };
  assert.equal(
    conversationLine({ conversationId: "c", startedAt: "2026-11-03T09:00:00Z", turns: [turn] }),
    "3 Nov 2026, 09:05 · 1 turn",
  );
  assert.equal(
    conversationLine({ conversationId: "c", startedAt: "2026-11-03T09:00:00Z", turns: [] }),
    "3 Nov 2026, 09:00 · 0 turns",
  );
  assert.equal(
    handoffLine({
      handoffId: "h",
      reference: "1A2B3C4D",
      traceId: "t",
      kind: "complaint",
      cue: "complain",
      message: "I want to complain",
      createdAt: "2026-11-03T09:05:00Z",
      status: "open",
    }),
    "Complaint · ref 1A2B3C4D · open · 3 Nov 2026, 09:05",
  );
});

test("parts that could not be read, and conversations not shown, are said in plain words", () => {
  assert.equal(unavailableNotice(record), null);
  assert.equal(
    unavailableNotice({ ...record, unavailable: ["goal", "handoffs"] }),
    "Could not read the goal or the handoff requests just now; the rest of the record is shown.",
  );
  assert.equal(conversationsShown(record), null);
  assert.equal(
    conversationsShown({
      ...record,
      conversations: Array.from({ length: 20 }, (_, i) => ({
        conversationId: `c-${i}`,
        startedAt: "",
        turns: [],
      })),
      conversationCount: 23,
    }),
    "Showing the newest 20 of 23 conversations.",
  );
});
