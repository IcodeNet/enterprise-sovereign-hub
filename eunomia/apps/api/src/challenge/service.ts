import { randomUUID } from "node:crypto";
import {
  JsonChallengeRepository,
  type ChallengeRecord,
  type ChallengeRepository,
  type ChallengeStore,
} from "./store.js";
import type { ChallengeReason, ChallengeRequestedAction, ChallengeStatus } from "./contracts.js";
import { SerialQueue } from "../shared/serial-queue.js";
import { listScope } from "../auth/permissions.js";

export interface ChallengeCreateResult {
  record: ChallengeRecord;
  created: boolean;
}

export class ChallengeService {
  private readonly queue = new SerialQueue();
  private readonly store: ChallengeRepository;

  /** A record file (wrapped) or any ChallengeRepository, e.g. Postgres (roadmap 11a). */
  public constructor(store: ChallengeStore | ChallengeRepository) {
    this.store = "findSame" in store ? store : new JsonChallengeRepository(store);
  }

  public async create(input: {
    customerId: string;
    traceId: string;
    reason: ChallengeReason;
    requestedAction: ChallengeRequestedAction;
    details?: string;
  }): Promise<ChallengeCreateResult> {
    return this.queue.run(async () => {
      const existing = await this.store.findSame(input);
      if (existing) {
        const detailsChanged = (existing.details ?? "") !== (input.details ?? "");
        if (detailsChanged) {
          const updated: ChallengeRecord = {
            ...existing,
            details: input.details,
            updatedAt: new Date().toISOString(),
          };
          await this.store.update(updated);
          return { record: updated, created: false };
        }
        return { record: existing, created: false };
      }

      const now = new Date().toISOString();
      const record: ChallengeRecord = {
        challengeId: randomUUID(),
        customerId: input.customerId,
        traceId: input.traceId,
        reason: input.reason,
        requestedAction: input.requestedAction,
        details: input.details,
        status: "open",
        createdAt: now,
        updatedAt: now,
      };
      const kept = await this.store.insert(record);
      return { record: kept, created: kept.challengeId === record.challengeId };
    });
  }

  public async updateStatus(input: {
    challengeId: string;
    status: ChallengeStatus;
    reviewedBy: string;
    reviewerNote?: string;
  }): Promise<ChallengeRecord | null> {
    return this.queue.run(async () => {
      const existing = await this.store.get(input.challengeId);
      if (existing === null) return null;
      const updated: ChallengeRecord = {
        ...existing,
        status: input.status,
        // No note given (the reviewer queue sends only the status): the note
        // already written stays. Review of PR #213, point B4.
        reviewerNote: input.reviewerNote ?? existing.reviewerNote,
        reviewedBy: input.reviewedBy,
        updatedAt: new Date().toISOString(),
      };
      await this.store.update(updated);
      return updated;
    });
  }

  public async listForUser(input: {
    customerId: string;
    role: "customer" | "reviewer";
  }): Promise<ChallengeRecord[]> {
    return this.store.list(listScope(input));
  }

  public async get(challengeId: string): Promise<ChallengeRecord | null> {
    return this.store.get(challengeId);
  }
}
