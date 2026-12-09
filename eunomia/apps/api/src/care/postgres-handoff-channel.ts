/**
 * Requests to hand a customer to a person, in Postgres (roadmap 11a): the
 * same channel as the file (the customer's words masked, a short reference
 * for them, status open), kept where the conversation they came from is.
 * A client's own channel (Teams, a CRM) still plugs in behind the port.
 */
import type { Pool } from "pg";
import type { CareKind } from "./care-signals.js";
import { handoffReference, type HandoffChannel, type HandoffRequest } from "./handoff.js";
import { maskText } from "../trace/trace-mask.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const HANDOFFS_SCHEMA = `
create table if not exists handoffs (
  handoff_id text primary key,
  reference text not null,
  trace_id text not null,
  customer_id text not null,
  kind text not null,
  cue text not null,
  message text not null,
  created_at timestamptz not null,
  status text not null check (status in ('open')),
  schema_version integer not null default 1
);
create index if not exists handoffs_customer on handoffs (customer_id, created_at);
`;

interface Row {
  handoff_id: string;
  reference: string;
  trace_id: string;
  customer_id: string;
  kind: CareKind;
  cue: string;
  message: string;
  created_at: Date;
  status: "open";
}

export class PostgresHandoffChannel implements HandoffChannel {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, HANDOFFS_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async open(
    input: Omit<HandoffRequest, "reference" | "status" | "message"> & { message: string },
  ): Promise<HandoffRequest> {
    await this.ready();
    const request: HandoffRequest = {
      ...input,
      message: maskText(input.message),
      reference: handoffReference(input.handoffId),
      status: "open",
    };
    await this.pool.query(
      `insert into handoffs (handoff_id, reference, trace_id, customer_id, kind, cue, message, created_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        request.handoffId,
        request.reference,
        request.traceId,
        request.customerId,
        request.kind,
        request.cue,
        request.message,
        request.createdAt,
        request.status,
      ],
    );
    return request;
  }

  public async forCustomer(customerId: string): Promise<HandoffRequest[]> {
    await this.ready();
    const result = await this.pool.query<Row>(
      "select * from handoffs where customer_id = $1 order by created_at desc",
      [customerId],
    );
    return result.rows.map((row) => ({
      handoffId: row.handoff_id,
      reference: row.reference,
      traceId: row.trace_id,
      customerId: row.customer_id,
      kind: row.kind,
      cue: row.cue,
      message: row.message,
      createdAt: row.created_at.toISOString(),
      status: row.status,
    }));
  }
}
