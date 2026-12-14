/**
 * Where each write is recorded (docs/platform-tools.md, Writes, point 5):
 * who, what, which account, when, and the platform's answer. The record is
 * also the write's idempotency key: its id is sent with every request for
 * it, so a double press or a retry can never make the change twice.
 */
import { FileJsonRecordStore } from "../shared/file-json-record-store.js";

/**
 * - offered: the card is shown; nothing has been sent.
 * - sending: the request is on its way (a crash here reads as unconfirmed).
 * - done / refused: the platform's answer, final.
 * - unconfirmed: no answer we could trust; sending again (same key) is safe.
 */
export type WriteStatus = "offered" | "sending" | "done" | "refused" | "unconfirmed";

/**
 * One choice the card offers, with the facts its line was filled from:
 * an account (giving notice), or a collection (a missed bin). `accountId`
 * is the choice's id either way; the request names it by the write's own
 * field (writes/kinds.ts, optionField).
 */
export interface WriteOption {
  accountId: string;
  /** "Harborview Savings · 90-Day Notice Saver", or "Recycling". */
  account: string;
  /** The option line's placeholders, already formatted ("£65,000.00"). */
  facts: Record<string, string>;
  /** The whole amount the write is for, in pence (giving notice: the balance); absent: no amount. */
  wholeMinorUnits?: number;
  /**
   * Set when the customer may choose part of it, from the bank's own terms:
   * the smallest and largest part, in pence. Absent: the whole only.
   */
  part?: { minMinorUnits: number; maxMinorUnits: number };
}

export interface WriteRecord {
  writeId: string;
  customerId: string;
  /**
   * The partner whose conversation showed the card, through the partner API
   * (issue #47); only that partner's keys may look it up or confirm it there.
   * Absent: the customer's own web chat showed it (or it predates #47 and its
   * partner is not known), and no partner can reach it.
   */
  partnerId?: string;
  /** The write's name in the pack ("giveNotice"). */
  write: string;
  /** The turn that showed the card. */
  traceId: string;
  createdAt: string;
  /** After this the card can no longer be confirmed (a retry of a sent request still can). */
  expiresAt: string;
  status: WriteStatus;
  options: WriteOption[];
  /** Whether the platform said it can undo this write (the card warned if not). */
  undoable: boolean;
  /** The account the customer confirmed; fixed from the first press on. */
  accountId?: string;
  /** The part the customer chose, in pence; absent: the whole. Fixed from the first press on. */
  amountMinorUnits?: number;
  /** Requests sent for this write, all with the same key. */
  attempts: number;
  firstSentAt?: string;
  lastSentAt?: string;
  completedAt?: string;
  /** The platform's answer, or why there was none we could trust. */
  result?: {
    reference?: string;
    availableOn?: string;
    amountMinorUnits?: number;
    reason?: string;
    failure?: string;
  };
  /** What the customer was told about the outcome. */
  message?: string;
}

/**
 * What the write service needs from wherever writes are kept: insert, read,
 * and an update that applies only if the record is still as it was read
 * (status and attempts), so two presses, or two servers, cannot both send.
 */
export interface WriteRepository {
  insert(record: WriteRecord): Promise<void>;
  get(writeId: string): Promise<WriteRecord | null>;
  /** Saves `updated` if the stored record still has `expected`; returns whether it did. */
  update(
    updated: WriteRecord,
    expected: Pick<WriteRecord, "status" | "attempts">,
  ): Promise<boolean>;
}

/**
 * Writes in a record file, for running without a database. One server only:
 * the updates are queued one after another in this process, so a check and
 * its save cannot interleave with another press.
 */
export class JsonWriteRepository implements WriteRepository {
  private readonly store: FileJsonRecordStore<WriteRecord>;
  private queue: Promise<unknown> = Promise.resolve();

  public constructor(path: string) {
    this.store = new FileJsonRecordStore<WriteRecord>(path);
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  public insert(record: WriteRecord) {
    return this.serial(async () => {
      await this.store.save([...(await this.store.list()), record]);
    });
  }

  public get(writeId: string) {
    return this.serial(
      async () => (await this.store.list()).find((r) => r.writeId === writeId) ?? null,
    );
  }

  public update(updated: WriteRecord, expected: Pick<WriteRecord, "status" | "attempts">) {
    return this.serial(async () => {
      const records = await this.store.list();
      const index = records.findIndex((r) => r.writeId === updated.writeId);
      const current = records[index];
      if (!current || current.status !== expected.status || current.attempts !== expected.attempts)
        return false;
      records[index] = updated;
      await this.store.save(records);
      return true;
    });
  }
}
