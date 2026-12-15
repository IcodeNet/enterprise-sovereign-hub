import type { Pool } from "pg";
import type {
  AssigneeType,
  ConversationStatus,
  PublicConversation,
  PublicConversationStore,
  ReceiptInput,
  ReceiptStart,
} from "./conversations.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const PUBLIC_CONVERSATIONS_SCHEMA = `
create table if not exists public_conversations (
  id text primary key,
  conversation_id uuid not null unique,
  customer_id text not null,
  channel text not null,
  status text not null check (status in ('open', 'with_person', 'finished')),
  assignee_type text not null check (assignee_type in ('agent', 'person')),
  assignee_id text,
  metadata jsonb,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
-- Rows from before partners existed all belong to the one 'legacy' partner (see keys.ts).
alter table public_conversations add column if not exists partner_id text not null default 'legacy';
create index if not exists public_conversations_customer on public_conversations (customer_id);
create table if not exists public_message_receipts (
  conversation_id text not null,
  message_id text not null,
  customer_id text not null,
  body_hash text not null,
  status text not null check (status in ('in_progress', 'done')),
  started_at timestamptz not null,
  response jsonb,
  primary key (conversation_id, message_id)
);
create index if not exists public_message_receipts_customer on public_message_receipts (customer_id);
`;

interface ConversationRow {
  id: string;
  conversation_id: string;
  partner_id: string;
  customer_id: string;
  channel: string;
  status: ConversationStatus;
  assignee_type: AssigneeType;
  assignee_id: string | null;
  metadata: unknown;
  created_at: Date;
  updated_at: Date;
}

const fromRow = (row: ConversationRow): PublicConversation => ({
  id: row.id,
  conversationId: row.conversation_id,
  partnerId: row.partner_id,
  customerId: row.customer_id,
  channel: row.channel,
  status: row.status,
  assigneeType: row.assignee_type,
  assigneeId: row.assignee_id,
  metadata: row.metadata,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export class PostgresPublicConversationStore implements PublicConversationStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  /** The tables exist before the first read or write; a failed attempt is tried again next time. */
  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, PUBLIC_CONVERSATIONS_SCHEMA).catch(
      (error: unknown) => {
        this.migrated = null;
        throw error;
      },
    );
    return this.migrated;
  }

  public async create(c: PublicConversation) {
    await this.ready();
    const inserted = await this.pool.query<ConversationRow>(
      `insert into public_conversations
       (id, conversation_id, partner_id, customer_id, channel, status, assignee_type, assignee_id, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (id) do nothing returning *`,
      [
        c.id,
        c.conversationId,
        c.partnerId,
        c.customerId,
        c.channel,
        c.status,
        c.assigneeType,
        c.assigneeId,
        c.metadata === undefined ? null : JSON.stringify(c.metadata),
        c.createdAt,
        c.updatedAt,
      ],
    );
    if (inserted.rows[0]) return { conversation: fromRow(inserted.rows[0]), created: true };
    // Ids are global, so the one under this id may be another partner's: the caller checks.
    const found = await this.pool.query<ConversationRow>(
      "select * from public_conversations where id = $1",
      [c.id],
    );
    const existing = found.rows[0] ? fromRow(found.rows[0]) : null;
    if (!existing) throw new Error("public conversation vanished during create");
    return { conversation: existing, created: false };
  }

  public async get(partnerId: string, id: string) {
    await this.ready();
    const result = await this.pool.query<ConversationRow>(
      "select * from public_conversations where id = $1 and partner_id = $2",
      [id, partnerId],
    );
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }

  public async update(
    partnerId: string,
    id: string,
    change: Pick<PublicConversation, "status" | "assigneeType" | "assigneeId" | "updatedAt">,
  ) {
    await this.ready();
    const result = await this.pool.query<ConversationRow>(
      `update public_conversations
       set status = $2, assignee_type = $3, assignee_id = $4, updated_at = $5
       where id = $1 and partner_id = $6 returning *`,
      [id, change.status, change.assigneeType, change.assigneeId, change.updatedAt, partnerId],
    );
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }

  /** One statement, so two copies of a message cannot both start: the unique row decides. */
  public async beginReceipt(input: ReceiptInput): Promise<ReceiptStart> {
    await this.ready();
    const started = await this.pool.query(
      `insert into public_message_receipts
       (conversation_id, message_id, customer_id, body_hash, status, started_at)
       values ($1, $2, $3, $4, 'in_progress', $5)
       on conflict (conversation_id, message_id) do update set started_at = excluded.started_at
       where public_message_receipts.status = 'in_progress'
         and public_message_receipts.started_at < $6
         and public_message_receipts.body_hash = excluded.body_hash
       returning message_id`,
      [
        input.conversationId,
        input.messageId,
        input.customerId,
        input.bodyHash,
        input.at,
        input.staleBefore,
      ],
    );
    if (started.rows[0]) return { kind: "started" };
    const existing = await this.pool.query<{
      status: "in_progress" | "done";
      body_hash: string;
      response: unknown;
    }>(
      `select status, body_hash, response from public_message_receipts
       where conversation_id = $1 and message_id = $2`,
      [input.conversationId, input.messageId],
    );
    const row = existing.rows[0];
    // Removed by a failed attempt in the moment between the two statements: ask again.
    if (!row) return { kind: "in_progress" };
    if (row.body_hash !== input.bodyHash) return { kind: "conflict" };
    return row.status === "done"
      ? { kind: "done", response: row.response }
      : { kind: "in_progress" };
  }

  public async completeReceipt(conversationId: string, messageId: string, response: unknown) {
    await this.ready();
    await this.pool.query(
      `update public_message_receipts set status = 'done', response = $3
       where conversation_id = $1 and message_id = $2`,
      [conversationId, messageId, JSON.stringify(response)],
    );
  }

  public async abandonReceipt(conversationId: string, messageId: string) {
    await this.ready();
    await this.pool.query(
      `delete from public_message_receipts where conversation_id = $1 and message_id = $2`,
      [conversationId, messageId],
    );
  }
}
