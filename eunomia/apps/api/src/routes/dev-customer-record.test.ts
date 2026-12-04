import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { memoryHandoffChannel } from "../care/handoff.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { MemoryGoalStore, type GoalInput, type GoalStore } from "../goals/goal-store.js";
import {
  RECORD_MAX_CONVERSATIONS,
  registerDevCustomerRecordRoutes,
  type CustomerRecordDeps,
  type CustomerRecordView,
} from "./dev-customer-record.js";

const goal: GoalInput = {
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000,
  targetDate: "2028-06-30",
  accessNeed: "within_3_months",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
};

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

const turn = (at: string, userMessage: string) => ({
  at,
  traceId: `trace-${userMessage}`,
  userMessage,
  reply: "ok",
  intent: "balance",
  toolCalled: null,
});

const down = async () => {
  throw new Error("connection refused");
};

async function appWith(enabled: boolean, deps: CustomerRecordDeps) {
  const app = Fastify();
  registerDevCustomerRecordRoutes(app, enabled, deps);
  await app.ready();
  return app;
}

const get = (app: Awaited<ReturnType<typeof appWith>>, token?: string) =>
  app.inject({
    method: "GET",
    url: "/v1/dev/customer-record",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

test("the record holds the signed-in customer's goal versions, conversations and handoffs, newest first", async () => {
  const goals = new MemoryGoalStore();
  await goals.set("customer-001", goal, "2026-11-01T10:00:00Z", "g-1");
  await goals.set(
    "customer-001",
    { ...goal, targetDate: "2027-06-30" },
    "2026-11-02T10:00:00Z",
    "g-1",
  );
  await goals.set("customer-002", goal, "2026-11-02T10:00:00Z", "g-2");
  const conversations = memoryConversations();
  await conversations.appendTurn("c-old", "customer-001", turn("2026-11-01T09:00:00Z", "a"));
  await conversations.appendTurn("c-new", "customer-001", turn("2026-11-03T09:00:00Z", "b"));
  await conversations.appendTurn("c-theirs", "customer-002", turn("2026-11-03T09:00:00Z", "c"));
  const handoff = memoryHandoffChannel();
  const care = { traceId: "t", kind: "vulnerability", cue: "lost my job" } as const;
  await handoff.open({
    ...care,
    handoffId: "h-1",
    customerId: "customer-001",
    message: "I lost my job",
    createdAt: "2026-11-01T00:00:00Z",
  });
  await handoff.open({
    ...care,
    handoffId: "h-2",
    customerId: "customer-002",
    message: "I lost my job",
    createdAt: "2026-11-01T00:00:00Z",
  });

  const app = await appWith(true, { goals, conversations, handoff });
  const response = await get(app, "demo-customer-001");
  assert.equal(response.statusCode, 200);
  const record = response.json() as CustomerRecordView;
  assert.equal(record.customerId, "customer-001");
  assert.equal(record.goal.current?.targetDate, "2027-06-30");
  assert.deepEqual(
    record.goal.versions.map((v) => [v.version, v.endedBy]),
    [
      [2, null],
      [1, "changed"],
    ],
  );
  assert.deepEqual(
    record.conversations.map((c) => c.conversationId),
    ["c-new", "c-old"],
  );
  assert.deepEqual(
    record.handoffs.map((h) => h.handoffId),
    ["h-1"],
  );
  assert.equal(response.body.includes("customer-002"), false, "nobody else's record");
  assert.deepEqual(record.unavailable, []);
  await app.close();
});

test("only the newest conversations are shown, with the full count", async () => {
  const conversations = memoryConversations();
  for (let day = 1; day <= RECORD_MAX_CONVERSATIONS + 2; day += 1) {
    const at = new Date(Date.UTC(2026, 9, day)).toISOString();
    await conversations.appendTurn(`c-${day}`, "customer-001", turn(at, `q${day}`));
  }
  const app = await appWith(true, {
    goals: new MemoryGoalStore(),
    conversations,
    handoff: memoryHandoffChannel(),
  });
  const record = (await get(app, "demo-customer-001")).json() as CustomerRecordView;
  assert.equal(record.conversations.length, RECORD_MAX_CONVERSATIONS);
  assert.equal(record.conversationCount, RECORD_MAX_CONVERSATIONS + 2);
  assert.equal(record.conversations[0]?.conversationId, `c-${RECORD_MAX_CONVERSATIONS + 2}`);
  await app.close();
});

test("a store that is down is named, and the rest of the record is still served", async () => {
  const goals: GoalStore = {
    current: down,
    set: down,
    withdraw: down,
    history: down,
    deleteCustomer: down,
  };
  const conversations = memoryConversations();
  await conversations.appendTurn("c-1", "customer-001", turn("2026-11-01T09:00:00Z", "a"));
  const app = await appWith(true, { goals, conversations, handoff: memoryHandoffChannel() });
  const response = await get(app, "demo-customer-001");
  assert.equal(response.statusCode, 200);
  const record = response.json() as CustomerRecordView;
  assert.deepEqual(record.unavailable, ["goal"]);
  assert.equal(record.goal.current, null);
  assert.equal(record.conversations.length, 1);
  await app.close();
});

test("off wherever developer tools are off, and never without sign-in", async () => {
  const deps = {
    goals: new MemoryGoalStore(),
    conversations: memoryConversations(),
    handoff: memoryHandoffChannel(),
  };
  const off = await appWith(false, deps);
  assert.equal((await get(off, "demo-customer-001")).statusCode, 404);
  await off.close();
  const on = await appWith(true, deps);
  assert.equal((await get(on)).statusCode, 401);
  await on.close();
});
