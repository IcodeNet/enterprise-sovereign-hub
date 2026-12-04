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

export interface ApprovalServiceOptions {
  approvalTtlSeconds?: number;
  /** What runs after approval, per action type (a port: tests and deployments pass their own). */
  executors?: ApprovalExecutors;
  log?: { error(obj: object, msg: string): void };
}

const DEFAULT_APPROVAL_TTL_SECONDS = 3600;

export class ApprovalService {
  private readonly approvalTtlSeconds: number;
  private readonly executors: ApprovalExecutors;
  private readonly log: { error(obj: object, msg: string): void };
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
    return this.queue.run(async () => {
      const record = await this.store.get(input.approvalId);
      /**
       * Only a pending request is decided: before, an approved request could
       * still be flipped to rejected by a second reviewer until it ran (found
       * moving approvals to Postgres, 2026-11-06). A decision stands once made.
       */
      if (record === null || record.status !== "pending") return record;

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
    return this.queue.run(async () => {
      const record = await this.store.get(approvalId);
      if (record === null || record.status !== "approved") return record;

      const executor = this.executors[record.actionType];
      let updated: ApprovalRecord;
      if (executor === undefined) {
        // Fail closed: an approved action that cannot run is never reported as run.
        this.log.error(
          { approvalId, actionType: record.actionType },
          "approved action has no executor; not executed",
        );
        updated = {
          ...record,
          status: "failed",
          executionResult: `not executed: no executor for ${record.actionType}`,
        };
      } else {
        try {
          const result = await executor(record);
          updated = { ...record, status: "executed", executionResult: "executed", result };
        } catch (error) {
          // Fail closed: nothing half-run is shown to the customer.
          updated = {
            ...record,
            status: "failed",
            executionResult: `not executed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      return this.store.update(updated, "approved");
    });
  }

  public async get(approvalId: string): Promise<ApprovalRecord | null> {
    return this.store.get(approvalId);
  }
}
