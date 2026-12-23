import type { ExecutionResult } from "./executors.js";
import type { ApprovalActionType } from "../agent/action-policy.js";
import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";

/** "failed": approved, but execution could not run safely (e.g. no recorded consent). */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "executed"
  | "failed";

export interface ApprovalRecord {
  approvalId: string;
  customerId: string;
  actionType: ApprovalActionType;
  payload: Record<string, unknown>;
  idempotencyKey: string;
  createdAt: string;
  expiresAt: string;
  status: ApprovalStatus;
  decidedAt?: string;
  decidedBy?: string;
  executionResult?: string;
  /** What the customer sees once an approved action has run. */
  result?: ExecutionResult;
}

export type ApprovalStore = JsonRecordStore<ApprovalRecord>;

/**
 * What the approval service needs from wherever approvals are kept
 * (roadmap 11a): the pending request a key already made, insert, read, and
 * an update that applies only if the record is still as it was read. A
 * record file without a database; Postgres with one.
 */
export interface ApprovalRepository {
  findPending(
    customerId: string,
    idempotencyKey: string,
    nowIso: string,
  ): Promise<ApprovalRecord | null>;
  insert(record: ApprovalRecord): Promise<ApprovalRecord>;
  get(approvalId: string): Promise<ApprovalRecord | null>;
  /** Saves `updated` if the record's status is still `expected`; returns what is stored. */
  update(updated: ApprovalRecord, expected: ApprovalStatus): Promise<ApprovalRecord>;
}

/**
 * The reviewer queue's read of approvals (E09, doc 23, section 3, item 5):
 * every request still waiting for a reviewer (status "pending" and not past
 * its expiry time), oldest first, at most `limit`. Read only; kept apart from
 * ApprovalRepository so the approval service and its rules are unchanged.
 */
export interface PendingApprovalList {
  listPending(nowIso: string, limit: number): Promise<ApprovalRecord[]>;
}

/** Approvals in a record file (before 11a; still used without a database). */
export class JsonApprovalRepository implements ApprovalRepository, PendingApprovalList {
  public constructor(private readonly store: ApprovalStore) {}

  public async findPending(customerId: string, idempotencyKey: string, nowIso: string) {
    return (
      (await this.store.list()).find(
        (r) =>
          r.customerId === customerId &&
          r.idempotencyKey === idempotencyKey &&
          r.status === "pending" &&
          r.expiresAt > nowIso,
      ) ?? null
    );
  }

  public async listPending(nowIso: string, limit: number) {
    return (await this.store.list())
      .filter((r) => r.status === "pending" && r.expiresAt > nowIso)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .slice(0, limit);
  }

  public async insert(record: ApprovalRecord) {
    await this.store.save([...(await this.store.list()), record]);
    return record;
  }

  public async get(approvalId: string) {
    return (await this.store.list()).find((r) => r.approvalId === approvalId) ?? null;
  }

  public async update(updated: ApprovalRecord, expected: ApprovalStatus) {
    const records = await this.store.list();
    const index = records.findIndex((r) => r.approvalId === updated.approvalId);
    if (index < 0 || records[index]!.status !== expected) return records[index] ?? updated;
    records[index] = updated;
    await this.store.save(records);
    return updated;
  }
}

export class FileApprovalStore
  extends FileJsonRecordStore<ApprovalRecord>
  implements ApprovalStore {}
