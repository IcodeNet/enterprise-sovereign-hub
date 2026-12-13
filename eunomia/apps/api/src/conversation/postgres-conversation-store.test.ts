import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresConversationStore } from "./postgres-conversation-store.js";
import {
  ConversationOwnershipError,
  JsonConversationStore,
  type Conversation,
  type ConversationStore,
} from "./store.js";

const turn = (userMessage: string, at: string) => ({
  at,
  traceId: randomUUID(),
  userMessage,
  reply: "You have £157,500.00 across 3 savings accounts.",
  intent: "balance",
  toolCalled: "getAccountDetails",
  card: {
    title: "Account summary",
    rows: [{ label: "Total across all accounts", value: "£157,500.00" }],
  },
  context: {
    mode: "offline" as const,
    model: null,
    fallbackReason: null,
    classifier: "rule",
    versions: {
      composePrompt: "c1",
      classifyPrompt: "k1",
      data: "d1",
      verifierSet: "1",
      release: "dev",
    },
    commit: "abc123",
    installation: "eunomia",
    faqSource: "builtin" as const,
  },
});

/** The same behaviour from every store: the file store today, Postgres from 11a. */
async function contract(store: ConversationStore) {
  const me = `customer-${randomUUID()}`;
  const other = `customer-${randomUUID()}`;
  const [c1, c2] = [randomUUID(), randomUUID()];
  assert.equal(
    (await store.appendTurn(c1, me, turn("a", "2026-11-06T10:00:00.000Z"))).turnNumber,
    1,
  );
  assert.equal(
    (await store.appendTurn(c1, me, turn("b", "2026-11-06T10:01:00.000Z"))).turnNumber,
    2,
  );
  await store.appendTurn(c2, me, turn("c", "2026-11-06T11:00:00.000Z"));
  // Another customer's conversation id is refused.
  await assert.rejects(
    store.appendTurn(c1, other, turn("x", "2026-11-06T12:00:00.000Z")),
    ConversationOwnershipError,
  );

  const kept = await store.get(c1);
  assert.deepEqual(
    kept?.turns.map((t) => [t.turnNumber, t.userMessage]),
    [
      [1, "a"],
      [2, "b"],
    ],
  );
  // What was shown and what it ran against come back as stored.
  assert.equal(kept?.turns[0]?.card?.rows[0]?.value, "£157,500.00");
  assert.equal(kept?.turns[0]?.context?.versions.classifyPrompt, "k1");
  // Newest conversation first.
  assert.deepEqual(
    (await store.forCustomer(me)).map((c) => c.conversationId),
    [c2, c1],
  );

  assert.equal(await store.deleteCustomer(me), 2);
  assert.equal(await store.get(c1), null);
  assert.deepEqual(await store.forCustomer(me), []);
}

test("the file store keeps the conversation contract", async () => {
  let rows: Conversation[] = [];
  await contract(
    new JsonConversationStore({
      list: async () => structuredClone(rows),
      save: async (next) => {
        rows = structuredClone(next);
      },
    }),
  );
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "the Postgres store keeps the contract, and two turns at once never share a number",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      const store = new PostgresConversationStore(pool);
      await contract(store);
      const me = `customer-${randomUUID()}`;
      const id = randomUUID();
      const numbers = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          store
            .appendTurn(id, me, turn(`q${i}`, "2026-11-06T10:00:00.000Z"))
            .then((t) => t.turnNumber),
        ),
      );
      assert.deepEqual(
        [...numbers].sort((a, b) => a - b),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      await store.deleteCustomer(me);
    } finally {
      await pool.end();
    }
  },
);

test(
  "with a database, a chat turn is kept in Postgres with what it showed and ran against",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const { buildApp } = await import("../server.js");
    const { withTempDir } = await import("../shared/test-temp-dir.js");
    const { join } = await import("node:path");
    await withTempDir("eunomia-pg-turn-", async (dir) => {
      const app = buildApp({
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        devTools: true,
        logger: false,
      });
      const conversationId = randomUUID();
      try {
        const headers = { authorization: "Bearer demo-customer-004" };
        await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers,
          payload: { message: "What's my balance?", conversationId },
        });
        const pool = new pg.Pool({ connectionString: databaseUrl });
        try {
          const stored = await new PostgresConversationStore(pool).get(conversationId);
          assert.equal(stored?.customerId, "customer-004");
          assert.equal(stored?.turns[0]?.intent, "balance");
          assert.ok(stored?.turns[0]?.card?.rows.length);
          assert.equal(stored?.turns[0]?.context?.classifier, "rule");
          // Only the conversation this test made: the local database may hold a developer's own.
          await pool.query("delete from conversations where conversation_id = $1", [
            conversationId,
          ]);
        } finally {
          await pool.end();
        }
      } finally {
        await app.close();
      }
    });
  },
);
