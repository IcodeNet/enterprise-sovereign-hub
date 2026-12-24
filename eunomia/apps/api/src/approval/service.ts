import type { ApprovalActionType } from "../agent/action-policy.js";
import { randomUUID } from "node:crypto";
import {
  JsonApprovalRepository,
  type ApprovalRecord,
  type ApprovalRepository,
  type ApprovalStatus,
  type ApprovalStore,
} from "./store.js";
import type { ApprovalExecutors } from "./executors.js";
import { SerialQueue } from "../shared/serial-queue.js";

export type ApprovalDecision = "approved" | "rejected";

/**
 * What one decide call did. `applied` is true only when this call's own
 * conditional write took the request out of "pending": to the decision asked
 * for, or to "expired" when it was past its expiry time. A call that found it
 * already decided (or lost the write to another server) has `applied` false.
 */
export interface DecideResult {
  record: ApprovalRecord | null;
  applied: boolean;
}

/**
 * What one execute call did. `completed` is true only when this call claimed
 * the approved request, ran it (or found it could not run) and recorded the
 * result: the one call, across every server, that finished the run.
 */
export interface ExecuteResult {
  record: ApprovalRecord | null;
  completed: boolean;
}

export interface ApprovalServiceOptions {
  approvalTtlSeconds?: number;
  /** What runs after approval, per action type (a port: tests and deployments pass their own). */
  executors?: ApprovalExecutors;
  log?: ApprovalLog;
}

/** Where the approval service writes its log lines (the server passes its own logger). */
export interface ApprovalLog {
  error(obj: object, msg: string): void;
  info?(obj: object, msg: string): void;
}

const DEFAULT_APPROVAL_TTL_SECONDS = 3600;

export class ApprovalService {
  private readonly approvalTtlSeconds: number;
  private readonly executors: ApprovalExecutors;
  private readonly log: ApprovalLog;
  private readonly queue = new SerialQueue();

  private readonly store: ApprovalRepository;

  /** A record file (wrapped) or any ApprovalRepository, e.g. Postgres. */
  public constructor(
    store: ApprovalStore | ApprovalRepository,
    options: ApprovalServiceOptions = {},
  ) {
    this.store = "findPending" in store ? store : new JsonApprovalRepository(store);
    this.approvalTtlSeconds = options.approvalTtlSeconds ?? DEFAULT_APPROVAL_TTL_SECONDS;
    this.executors = options.executors ?? {};
    this.log = options.log ?? { error: (obj, msg) => console.error(msg, obj) };
  }

  public async createPending(input: {
    customerId: string;
    actionType: ApprovalActionType;
    payload: Record<string, unknown>;
    idempotencyKey: string;
  }): Promise<ApprovalRecord> {
    return this.queue.run(async () => {
      /**
       * The key guards against a double submit of one request, so only a
       * still-pending, unexpired record is reused. A rejected, expired or
       * finished one means the customer is asking again: a new request.
       */
      const now = Date.now();
      const existing = await this.store.findPending(
        input.customerId,
        input.idempotencyKey,
        new Date(now).toISOString(),
      );
      if (existing !== null) return existing;

      const createdAt = new Date(now);
      const expiresAt = new Date(createdAt.getTime() + this.approvalTtlSeconds * 1000);
      const record: ApprovalRecord = {
        approvalId: randomUUID(),
        customerId: input.customerId,
        actionType: input.actionType,
        payload: input.payload,
        idempotencyKey: input.idempotencyKey,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        status: "pending",
      };

      return this.store.insert(record);
    });
  }

  public async decide(input: {
    approvalId: string;
    decision: ApprovalDecision;
    decidedBy: string;
  }): Promise<ApprovalRecord | null> {
    return (await this.decideWithResult(input)).record;
  }

  /** As `decide`, and says whether this call's own write applied (`applied`). */
  public async decideWithResult(input: {
    approvalId: string;
    decision: ApprovalDecision;
    decidedBy: string;
  }): Promise<DecideResult> {
    return this.queue.run(async () => {
      const record = await this.store.get(input.approvalId);
      /**
       * Only a pending request is decided: before, an approved request could
       * still be flipped to rejected by a second reviewer until it ran (found
       * moving approvals to Postgres, 2026-11-06). A decision stands once made.
       */
      if (record === null || record.status !== "pending") return { record, applied: false };

      if (new Date(record.expiresAt).getTime() <= Date.now()) {
        const updated: ApprovalRecord = { ...record, status: "expired" };
        return this.store.update(updated, record.status);
      }

      const status: ApprovalStatus = input.decision;
      const updated: ApprovalRecord = {
        ...record,
        status,
        decidedBy: input.decidedBy,
        decidedAt: new Date().toISOString(),
      };
      return this.store.update(updated, record.status);
    });
  }

  public async executeIfApproved(approvalId: string): Promise<ApprovalRecord | null> {
    return (await this.executeOnce(approvalId)).record;
  }

  /**
   * Runs an approved action at most once, however many servers share the
   * store (several API servers on one PostgreSQL database):
   * 1. claim it: one conditional write, "approved" to "executing", with the
   *    time (`executionStartedAt`) and a random claim id (`executionClaimId`).
   *    Of several servers trying at once, only one write applies;
   * 2. only the server whose claim applied runs the executor;
   * 3. record the result with a second conditional write, "executing" to
   *    "executed" or "failed", applied only while the stored claim id is
   *    still this call's own;
   * 4. log one line with the approval id, the action type and the outcome
   *    (no customer data), so whoever runs the server can see it ran.
   * If the server stops (or the store fails) between 1 and 3, the request
   * stays "executing" and is never run again by itself: the action may or may
   * not have run, and only a person can tell. Such a request is found by its
   * status and `executionStartedAt` (docs/runbooks/approval-stuck-executing.md).
   */
  public async executeOnce(approvalId: string): Promise<ExecuteResult> {
    return this.queue.run(async () => {
      const record = await this.store.get(approvalId);
      if (record === null || record.status !== "approved") return { record, completed: false };

      const claimId = randomUUID();
      const claim = await this.store.update(
        {
          ...record,
          status: "executing",
          executionStartedAt: new Date().toISOString(),
          executionClaimId: claimId,
        },
        "approved",
      );
      // Another server claimed it first: that one runs it, this one does not.
      if (!claim.applied) return { record: claim.record, completed: false };
      const claimed = claim.record;

      const executor = this.executors[claimed.actionType];
      let updated: ApprovalRecord;
      if (executor === undefined) {
        // Fail closed: an approved action that cannot run is never reported as run.
        this.log.error(
          { approvalId, actionType: claimed.actionType },
          "approved action has no executor; not executed",
        );
        updated = {
          ...claimed,
          status: "failed",
          executionResult: `not executed: no executor for ${claimed.actionType}`,
        };
      } else {
        try {
          const result = await executor(claimed);
          updated = { ...claimed, status: "executed", executionResult: "executed", result };
        } catch (error) {
          // Fail closed: nothing half-run is shown to the customer.
          updated = {
            ...claimed,
            status: "failed",
            executionResult: `not executed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      try {
        const done = await this.store.update(updated, "executing", claimId);
        if (done.applied) {
          this.log.info?.(
            { approvalId, actionType: claimed.actionType, outcome: updated.status },
            "approved action's result recorded",
          );
        } else {
          this.log.error(
            { approvalId, actionType: claimed.actionType, outcome: updated.status },
            "approved action's result was not recorded: the request no longer holds this server's claim",
          );
        }
        return { record: done.record, completed: done.applied };
      } catch (error) {
        this.log.error(
          { approvalId, outcome: updated.status, error: String(error) },
          "approved action's result could not be recorded; it stays executing and is not run again",
        );
        throw error;
      }
    });
  }

  public async get(approvalId: string): Promise<ApprovalRecord | null> {
    return this.store.get(approvalId);
  }
}
