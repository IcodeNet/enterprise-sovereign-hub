import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import type { ChallengeReason, ChallengeRequestedAction, ChallengeStatus } from "./contracts.js";

export interface ChallengeRecord {
  challengeId: string;
  customerId: string;
  traceId: string;
  reason: ChallengeReason;
  requestedAction: ChallengeRequestedAction;
  details?: string;
  status: ChallengeStatus;
  createdAt: string;
  updatedAt: string;
  reviewerNote?: string;
  reviewedBy?: string;
}

export type ChallengeStore = JsonRecordStore<ChallengeRecord>;

/** What the challenge service needs from wherever challenges are kept (roadmap 11a). */
export interface ChallengeRepository {
  /** The customer's challenge of this turn for this reason and action, if any. */
  findSame(
    key: Pick<ChallengeRecord, "customerId" | "traceId" | "reason" | "requestedAction">,
  ): Promise<ChallengeRecord | null>;
  insert(record: ChallengeRecord): Promise<ChallengeRecord>;
  update(record: ChallengeRecord): Promise<void>;
  get(challengeId: string): Promise<ChallengeRecord | null>;
  /** Every challenge, or one customer's. */
  list(customerId: string | null): Promise<ChallengeRecord[]>;
}

/** Challenges in a record file (before 11a; still used without a database). */
export class JsonChallengeRepository implements ChallengeRepository {
  public constructor(private readonly store: ChallengeStore) {}

  public async findSame(
    key: Pick<ChallengeRecord, "customerId" | "traceId" | "reason" | "requestedAction">,
  ) {
    return (
      (await this.store.list()).find(
        (r) =>
          r.customerId === key.customerId &&
          r.traceId === key.traceId &&
          r.reason === key.reason &&
          r.requestedAction === key.requestedAction,
      ) ?? null
    );
  }

  public async insert(record: ChallengeRecord) {
    await this.store.save([...(await this.store.list()), record]);
    return record;
  }

  public async update(record: ChallengeRecord) {
    await this.store.save(
      (await this.store.list()).map((r) => (r.challengeId === record.challengeId ? record : r)),
    );
  }

  public async get(challengeId: string) {
    return (await this.store.list()).find((r) => r.challengeId === challengeId) ?? null;
  }

  public async list(customerId: string | null) {
    const all = await this.store.list();
    return customerId === null ? all : all.filter((r) => r.customerId === customerId);
  }
}

export class FileChallengeStore
  extends FileJsonRecordStore<ChallengeRecord>
  implements ChallengeStore {}
