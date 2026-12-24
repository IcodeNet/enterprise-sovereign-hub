import type { ExecutionResult } from "./executors.js";
import type { ApprovalActionType } from "../agent/action-policy.js";
import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { SerialQueue } from "../shared/serial-queue.js";

/**
 * - "executing": approved, and one server has claimed it and is running it
 *   now. Only the server whose claim was written runs the action, so it runs
 *   at most once however many servers share the store. If that server stops
 *   before it records the result, the request stays "executing": it is never
 *   run again by itself (see `executionStartedAt`).
 * - "failed": approved, but execution could not run safely (e.g. no recorded consent).
 */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "executing"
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
  /**
   * When a server claimed the approved request to run it (status "executing").
   * A request still "executing" long after this time was claimed by a server
   * that stopped before it recorded the result: someone must check whether
   * the action ran. It is not run again by itself.
   */
  executionStartedAt?: string;
  /**
   * A random id the claiming server writes with "executing". The result is
   * written only while the stored claim id is still this one, so a server
   * can only finish a run it claimed itself. Records claimed before this
   * field existed have none.
   */
  executionClaimId?: string;
  executionResult?: string;
  /** What the customer sees once an approved action has run. */
  result?: ExecutionResult;
}

export type ApprovalStore = JsonRecordStore<ApprovalRecord>;

/**
 * What a conditional update did: `applied` is true only when this call's
 * write was the one stored (the status was still the one expected). Callers
 * use it, not timestamps or a read made earlier, to tell whether a change
 * was theirs.
 */
export interface ApprovalUpdate {
  /** What is stored now: this call's record if applied, otherwise the one that stands. */
  record: ApprovalRecord;
  applied: boolean;
}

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
  /**
   * Saves `updated` if the record's status is still `expected`, as one step
   * (no other write to the record can come between the check and the save);
   * returns what is stored and whether this call's write applied. With
   * `expectedClaimId`, the stored `executionClaimId` must also be that id
   * (the result of a run is written only by the server that claimed it).
   */
  update(
    updated: ApprovalRecord,
    expected: ApprovalStatus,
    expectedClaimId?: string,
  ): Promise<ApprovalUpdate>;
}

/**
 * How many requests are still "executing" with a claim older than `beforeIso`
 * (a request "executing" with no claim time counts too). Read only: used to
 * warn about stuck requests (docs/runbooks/approval-stuck-executing.md).
 */
export interface StuckExecutingCount {
  countExecutingBefore(beforeIso: string): Promise<number>;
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

/**
 * One queue per store object, shared by every repository made on it, so two
 * approval services given the same store (two servers in a test, or in one
 * process) cannot both pass the same status check: each read, check and save
 * runs whole before the next.
 */
const writeQueues = new WeakMap<ApprovalStore, SerialQueue>();

function writeQueueFor(store: ApprovalStore): SerialQueue {
  let queue = writeQueues.get(store);
  if (queue === undefined) {
    queue = new SerialQueue();
    writeQueues.set(store, queue);
  }
  return queue;
}

/**
 * Approvals in a record file or any other JsonRecordStore, such as one kept
 * in memory (before 11a; still used without a database). The conditional
 * update holds within one process only; several servers share approvals
 * only through PostgreSQL.
 */
export class JsonApprovalRepository
  implements ApprovalRepository, PendingApprovalList, StuckExecutingCount
{
  private readonly writes: SerialQueue;

  public constructor(private readonly store: ApprovalStore) {
    this.writes = writeQueueFor(store);
  }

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

  public async countExecutingBefore(beforeIso: string) {
    return (await this.store.list()).filter(
      (r) =>
        r.status === "executing" &&
        (r.executionStartedAt === undefined || r.executionStartedAt < beforeIso),
    ).length;
  }

  public async insert(record: ApprovalRecord) {
    return this.writes.run(async () => {
      await this.store.save([...(await this.store.list()), record]);
      return record;
    });
  }

  public async get(approvalId: string) {
    return (await this.store.list()).find((r) => r.approvalId === approvalId) ?? null;
  }

  public async update(
    updated: ApprovalRecord,
    expected: ApprovalStatus,
    expectedClaimId?: string,
  ): Promise<ApprovalUpdate> {
    return this.writes.run(async () => {
      const records = await this.store.list();
      const index = records.findIndex((r) => r.approvalId === updated.approvalId);
      if (
        index < 0 ||
        records[index]!.status !== expected ||
        (expectedClaimId !== undefined && records[index]!.executionClaimId !== expectedClaimId)
      ) {
        return { record: records[index] ?? updated, applied: false };
      }
      records[index] = updated;
      await this.store.save(records);
      return { record: updated, applied: true };
    });
  }
}

export class FileApprovalStore
  extends FileJsonRecordStore<ApprovalRecord>
  implements ApprovalStore {}
