import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import {
  MemoryPublicConversationStore,
  type PublicConversation,
  type PublicConversationStore,
  type ReceiptInput,
} from "./conversations.js";
import { PostgresPublicConversationStore } from "./postgres-conversations.js";
import { PostgresCustomerGrantStore } from "./postgres-customer-grants.js";
import { eraseCustomer } from "../privacy/erase-customer.js";

/** The partner every conversation in these tests belongs to. */
const PARTNER = "partner-test";
const NOW = "2026-11-08T12:00:00.000Z";
const EARLIER = "2026-11-08T11:00:00.000Z";

const conversation = (id: string, customerId: string): PublicConversation => ({
  id,
  conversationId: randomUUID(),
  partnerId: PARTNER,
  customerId,
  channel: "web",
  status: "open",
  assigneeType: "agent",
  assigneeId: null,
  metadata: { source: "test" },
  createdAt: NOW,
  updatedAt: NOW,
});

const receipt = (conversationId: string, overrides: Partial<ReceiptInput> = {}): ReceiptInput => ({
  conversationId,
  messageId: "m-1",
  customerId: "c",
  bodyHash: "hash-a",
  at: NOW,
  staleBefore: EARLIER,
  ...overrides,
});

async function contract(store: PublicConversationStore, unique: string) {
  const id = `c-${unique}`;
  const made = await store.create(conversation(id, "customer-a"));
  assert.equal(made.created, true);
  const again = await store.create(conversation(id, "customer-b"));
  assert.equal(again.created, false);
  assert.equal(again.conversation.customerId, "customer-a");
  const updated = await store.update(PARTNER, id, {
    status: "with_person",
    assigneeType: "person",
    assigneeId: "team",
    updatedAt: NOW,
  });
  assert.equal(updated?.status, "with_person");
  assert.equal((await store.get(PARTNER, id))?.assigneeId, "team");
  assert.deepEqual((await store.get(PARTNER, id))?.metadata, { source: "test" });

  assert.deepEqual(await store.beginReceipt(receipt(id)), { kind: "started" });
  assert.deepEqual(await store.beginReceipt(receipt(id)), { kind: "in_progress" });
  assert.deepEqual(await store.beginReceipt(receipt(id, { bodyHash: "hash-b" })), {
    kind: "conflict",
  });
  await store.completeReceipt(id, "m-1", { body: "the reply" });
  assert.deepEqual(await store.beginReceipt(receipt(id)), {
    kind: "done",
    response: { body: "the reply" },
  });

  // A crash left it in progress: taken over once it is older than the limit, not before.
  const crashed = receipt(id, { messageId: "m-2", at: EARLIER });
  assert.deepEqual(await store.beginReceipt(crashed), { kind: "started" });
  const tooSoon = { messageId: "m-2", staleBefore: "2026-11-08T10:00:00.000Z" };
  assert.deepEqual(await store.beginReceipt(receipt(id, tooSoon)), { kind: "in_progress" });
  assert.deepEqual(await store.beginReceipt(receipt(id, { messageId: "m-2", staleBefore: NOW })), {
    kind: "started",
  });

  await store.abandonReceipt(id, "m-2");
  assert.deepEqual(await store.beginReceipt(receipt(id, { messageId: "m-2" })), {
    kind: "started",
  });
  assert.equal(await store.get(PARTNER, "no-such-id"), null);
  // Another partner's key finds nothing under this id, and cannot change it.
  assert.equal(await store.get("partner-other", id), null);
  assert.equal(
    await store.update("partner-other", id, {
      status: "finished",
      assigneeType: "agent",
      assigneeId: null,
      updatedAt: NOW,
    }),
    null,
  );
  assert.equal((await store.get(PARTNER, id))?.status, "with_person");
  return id;
}

test("the memory store keeps the contract", async () => {
  await contract(new MemoryPublicConversationStore(), "memory");
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "the Postgres store keeps the contract, and of eight copies at once exactly one starts",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
    const store = new PostgresPublicConversationStore(pool);
    const unique = randomUUID();
    const raceId = `race-${unique}`;
    try {
      const id = await contract(store, unique);
      const results = await Promise.all(
        Array.from({ length: 8 }, () => store.beginReceipt(receipt(raceId))),
      );
      assert.equal(results.filter((result) => result.kind === "started").length, 1);
      assert.equal(results.filter((result) => result.kind === "in_progress").length, 7);
      await pool.query("delete from public_conversations where id = $1", [id]);
    } finally {
      await pool.query("delete from public_message_receipts where conversation_id like $1", [
        `%${unique}`,
      ]);
      await pool.end();
    }
  },
);

test(
  "erasing a customer removes their public conversations and receipts, and nobody else's",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const store = new PostgresPublicConversationStore(pool);
    const unique = randomUUID();
    const [gone, kept] = [`erase-${unique}`, `keep-${unique}`];
    try {
      await store.create(conversation(gone, gone));
      await store.create(conversation(kept, kept));
      await store.beginReceipt(receipt(gone, { customerId: gone }));
      await store.beginReceipt(receipt(kept, { customerId: kept }));
      const grants = new PostgresCustomerGrantStore(pool);
      await grants.grant(PARTNER, gone, new Date().toISOString());
      await grants.grant(PARTNER, kept, new Date().toISOString());
      const dry = await eraseCustomer(pool, gone, { dryRun: true });
      assert.equal(dry.rows.public_message_receipts, 1);
      assert.ok(await store.get(PARTNER, gone), "a dry run deletes nothing");
      const report = await eraseCustomer(pool, gone, { dryRun: false });
      assert.equal(report.rows.public_conversations, 1);
      assert.equal(report.rows.public_message_receipts, 1);
      assert.equal(report.rows.partner_customers, 1);
      assert.equal(await grants.allows(PARTNER, gone), false, "the grant went with the customer");
      assert.equal(await grants.allows(PARTNER, kept), true);
      assert.equal(await store.get(PARTNER, gone), null);
      assert.ok(await store.get(PARTNER, kept));
      assert.deepEqual(await store.beginReceipt(receipt(gone, { customerId: gone })), {
        kind: "started",
      });
    } finally {
      await pool.query("delete from public_conversations where id like $1", [`%${unique}`]);
      await pool.query("delete from public_message_receipts where conversation_id like $1", [
        `%${unique}`,
      ]);
      await pool.query("delete from partner_customers where customer_id like $1", [`%${unique}`]);
      await pool.end();
    }
  },
);
