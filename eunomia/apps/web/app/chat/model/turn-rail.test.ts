import assert from "node:assert/strict";
import test from "node:test";
import { buildRailTurns, clampCardTop, tickDistance } from "./turn-rail";
import type { TurnProgressCard } from "./turn-progress";
import type { ChatMessage } from "./types";

const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content });
const eunomia = (id: string, content: string): ChatMessage => ({ id, role: "assistant", content });

test("builds one rail turn per question with the reply that follows it", () => {
  const turns = buildRailTurns([
    user("u1", "What are my balances?"),
    eunomia("a1", "Here are your accounts:\nnorthfield-bank: £12500.00"),
    user("u2", "Check protection"),
    eunomia("a2", "All of your savings is protected."),
  ]);

  assert.deepEqual(
    turns.map((turn) => [turn.messageId, turn.question]),
    [
      ["u1", "What are my balances?"],
      ["u2", "Check protection"],
    ],
  );
  assert.equal(turns[0]?.replyPreview, "Here are your accounts: northfield-bank: £12500.00");
});

test("a question still waiting for its reply has an empty preview", () => {
  const turns = buildRailTurns([user("u1", "Hello")]);

  assert.equal(turns[0]?.replyPreview, "");
});

test("long replies are shortened for the hover card", () => {
  const turns = buildRailTurns([user("u1", "Hi"), eunomia("a1", "word ".repeat(60))]);

  assert.ok((turns[0]?.replyPreview.length ?? 0) <= 91);
  assert.ok(turns[0]?.replyPreview.endsWith("…"));
});

test("no messages means no rail", () => {
  assert.deepEqual(buildRailTurns([]), []);
});

const card = (messageId: string, status: TurnProgressCard["status"]): TurnProgressCard => ({
  id: `card-${messageId}`,
  messageId,
  queryPreview: "",
  startedAt: "2026-11-03T10:00:00.000Z",
  status,
  apiReceived: true,
});

test("each turn carries the status its observability card shows", () => {
  const turns = buildRailTurns(
    [user("u1", "Balances?"), eunomia("a1", "Here."), user("u2", "ISA?"), user("u3", "Rates?")],
    [card("u1", "completed"), card("u2", "blocked")],
  );

  assert.deepEqual(
    turns.map((turn) => turn.status),
    ["Completed", "Blocked", undefined],
  );
});

test("only the hovered tick and two neighbours either side are magnified", () => {
  const distances = [0, 1, 2, 3, 4, 5, 6].map((index) => tickDistance(index, 3));

  assert.deepEqual(distances, [undefined, 2, 1, 0, 1, 2, undefined]);
  assert.equal(tickDistance(3, null), undefined);
});

test("the hover card centres on its tick but never leaves the rail", () => {
  // Rail 400px tall, card 100px tall.
  assert.equal(clampCardTop(200, 100, 400), 150);
  assert.equal(clampCardTop(10, 100, 400), 0);
  assert.equal(clampCardTop(395, 100, 400), 300);
  // A card taller than the rail pins to the top instead of going negative.
  assert.equal(clampCardTop(50, 500, 400), 0);
});
