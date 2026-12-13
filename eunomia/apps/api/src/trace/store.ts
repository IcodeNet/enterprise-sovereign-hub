import type { TurnRecordRef } from "../shared/turn-facts.js";
import type { ConsentRecord } from "../agent/consent.js";
import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import type { LlmCall } from "../agent/llm-call.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";

export interface TraceRecord {
  traceId: string;
  turnId: string;
  customerId: string;
  intent: string;
  outcome: string;
  latencyMs: number;
  tokensIn: number | null;
  tokensOut: number | null;
  model: string | null;
  toolName: string | null;
  policyDecision: "allow" | "deny" | null;
  degradationReason: string | null;
  classifierPrimaryAttempted: boolean | null;
  classifierPrimaryAttempts: number | null;
  classifierFallbackUsed: boolean | null;
  errorClass: string | null;
  /** Live-model requests this turn (classifier rungs and the reply composer). */
  llmCalls?: LlmCall[];
  /** Checks of a model-written reply (online turns only), sent to Langfuse as boolean scores. */
  replyChecks?: Array<{ verifierId: string; passed: boolean }>;
  /** The customer's recorded consent, on turns that needed it (e.g. a portfolio spread). */
  consent?: ConsentRecord;
  /** The customer's goal in force for this turn, if any: which one and which version (owner decisions 2026-11-04). */
  goal?: TurnRecordRef;
  createdAt: string;
}

export type TraceStore = JsonRecordStore<TraceRecord>;

/**
 * What the trace service needs from wherever traces are kept (roadmap 11a):
 * keep a trace once, read one, and the model latencies the picker shows. A
 * record file without a database; Postgres with one, where every check
 * verdict is also a row of its own (the scores, readable without Langfuse).
 */
export interface TraceRepository {
  /** Keeps the trace unless one with its id exists; returns the one kept. */
  insertOnce(record: TraceRecord): Promise<{ record: TraceRecord; inserted: boolean }>;
  get(traceId: string): Promise<TraceRecord | null>;
  /** Each live-model turn's model and time to reply. */
  modelLatencies(): Promise<Array<{ model: string; latencyMs: number }>>;
}

/** Traces in a record file: the store before 11a, still used without a database. */
export class JsonTraceRepository implements TraceRepository {
  public constructor(private readonly store: TraceStore) {}

  public async insertOnce(record: TraceRecord) {
    const records = await this.store.list();
    const existing = records.find((r) => r.traceId === record.traceId);
    if (existing) return { record: existing, inserted: false };
    await this.store.save([...records, record]);
    return { record, inserted: true };
  }

  public async get(traceId: string) {
    return (await this.store.list()).find((r) => r.traceId === traceId) ?? null;
  }

  public async modelLatencies() {
    return (await this.store.list())
      .filter((r) => r.model && typeof r.latencyMs === "number")
      .map((r) => ({ model: r.model!, latencyMs: r.latencyMs }));
  }
}

export class FileTraceStore extends FileJsonRecordStore<TraceRecord> implements TraceStore {}
