/**
 * Conversation history in Postgres (decision 0001, roadmap 11a): the server's
 * own record of every turn, so history, labels and scores no longer depend
 * on a JSON file that a scaled-to-zero container loses, or on Langfuse.
 *
 * Two tables, as the review of the reference projects recommended:
 * - `conversations`: one row per thread (owner, start, schema version);
 * - `conversation_turns`: one row per turn, never updated (an audit
 *   record): what was asked, what was shown (reply and card) and what it ran
 *   against (the run context). Feedback and labels live apart and point at a
 *   turn by its trace id, so a late verdict never rewrites what was served.
 *
 * A turn is appended in one transaction under a lock on its conversation,
 * so two turns at once cannot take the same number, and a conversation id
 * belonging to another customer is refused, as in the file store.
 */
import type { Pool, PoolClient } from "pg";
import {
  ConversationOwnershipError,
  type Conversation,
  type ConversationStore,
  type ConversationTurn,
} from "./store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const CONVERSATIONS_SCHEMA = `
create table if not exists conversations (
  conversation_id text primary key,
  customer_id text not null,
  started_at timestamptz not null,
  schema_version integer not null default 1
);
create index if not exists conversations_customer on conversations (customer_id);
create table if not exists conversation_turns (
  conversation_id text not null references conversations (conversation_id) on delete cascade,
  turn_number integer not null check (turn_number > 0),
  at timestamptz not null,
  trace_id text not null unique,
  user_message text not null,
  reply text not null,
  intent text not null,
  tool_called text,
  card jsonb,
  context jsonb,
  schema_version integer not null default 1,
  primary key (conversation_id, turn_number)
);
`;

interface TurnRow {
  conversation_id: string;
  customer_id: string;
  started_at: Date;
  turn_number: number | null;
  at: Date | null;
  trace_id: string | null;
  user_message: string | null;
  reply: string | null;
  intent: string | null;
  tool_called: string | null;
  card: ConversationTurn["card"] | null;
  context: ConversationTurn["context"] | null;
}

const SELECT = `select c.conversation_id, c.customer_id, c.started_at, t.turn_number, t.at,
  t.trace_id, t.user_message, t.reply, t.intent, t.tool_called, t.card, t.context
  from conversations c left join conversation_turns t on t.conversation_id = c.conversation_id`;

/** Rows (one per turn, ordered) folded into conversations, in the order first seen. */
function fold(rows: TurnRow[]): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const row of rows) {
    let conversation = byId.get(row.conversation_id);
    if (!conversation) {
      conversation = {
        conversationId: row.conversation_id,
        customerId: row.customer_id,
        startedAt: row.started_at.toISOString(),
        turns: [],
      };
      byId.set(row.conversation_id, conversation);
    }
    if (row.turn_number === null) continue;
    conversation.turns.push({
      turnNumber: row.turn_number,
      at: row.at!.toISOString(),
      traceId: row.trace_id!,
      userMessage: row.user_message!,
      reply: row.reply!,
      intent: row.intent!,
      toolCalled: row.tool_called,
      ...(row.card ? { card: row.card } : {}),
      ...(row.context ? { context: row.context } : {}),
    });
  }
  return [...byId.values()];
}

export class PostgresConversationStore implements ConversationStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public async migrate(): Promise<void> {
    await runMigration(this.pool, CONVERSATIONS_SCHEMA);
  }

  /** The tables exist before the first read or write; a failed attempt is tried again next time. */
  public ready(): Promise<void> {
    this.migrated ??= this.migrate().catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async get(conversationId: string): Promise<Conversation | null> {
    await this.ready();
    const result = await this.pool.query<TurnRow>(
      `${SELECT} where c.conversation_id = $1 order by t.turn_number`,
      [conversationId],
    );
    return fold(result.rows)[0] ?? null;
  }

  public async appendTurn(
    conversationId: string,
    customerId: string,
    turn: Omit<ConversationTurn, "turnNumber">,
  ): Promise<ConversationTurn> {
    await this.ready();
    return this.transaction(async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [conversationId]);
      const owner = await client.query<{ customer_id: string }>(
        "select customer_id from conversations where conversation_id = $1",
        [conversationId],
      );
      if (owner.rows[0] && owner.rows[0].customer_id !== customerId) {
        throw new ConversationOwnershipError();
      }
      if (!owner.rows[0]) {
        await client.query(
          "insert into conversations (conversation_id, customer_id, started_at) values ($1, $2, $3)",
          [conversationId, customerId, turn.at],
        );
      }
      const next = await client.query<{ n: number }>(
        "select coalesce(max(turn_number), 0) + 1 as n from conversation_turns where conversation_id = $1",
        [conversationId],
      );
      const turnNumber = Number(next.rows[0]!.n);
      await client.query(
        `insert into conversation_turns (conversation_id, turn_number, at, trace_id, user_message,
           reply, intent, tool_called, card, context)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          conversationId,
          turnNumber,
          turn.at,
          turn.traceId,
          turn.userMessage,
          turn.reply,
          turn.intent,
          turn.toolCalled,
          turn.card ? JSON.stringify(turn.card) : null,
          turn.context ? JSON.stringify(turn.context) : null,
        ],
      );
      return { ...turn, turnNumber };
    });
  }

  /** Every conversation of one customer, the one with the newest turn first. */
  public async forCustomer(customerId: string): Promise<Conversation[]> {
    await this.ready();
    const result = await this.pool.query<TurnRow>(
      `${SELECT} where c.customer_id = $1
       order by (select coalesce(max(at), c.started_at) from conversation_turns x
                 where x.conversation_id = c.conversation_id) desc, c.conversation_id, t.turn_number`,
      [customerId],
    );
    return fold(result.rows);
  }

  /** A deletion request: every conversation of the customer, their turns with them. */
  public async deleteCustomer(customerId: string): Promise<number> {
    await this.ready();
    const result = await this.pool.query("delete from conversations where customer_id = $1", [
      customerId,
    ]);
    return result.rowCount ?? 0;
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const value = await run(client);
      await client.query("commit");
      return value;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
