/**
 * Delivers turns to the Langfuse review queues without ever losing one
 * (roadmap 17b). A request is written to the outbox file first, then sent;
 * it leaves the outbox only once Langfuse has accepted it. If Langfuse is
 * down, the entry stays, the owner is alerted, and the next flush (every
 * minute, and on every new request) tries again. This is the outbox pattern:
 * the local write is the commitment, the delivery follows.
 */
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { HttpStatusError, isRetryableStatus } from "../shared/retry.js";
import { SerialQueue } from "../shared/serial-queue.js";
import type { QueueKind, ReviewQueues, TraceScore } from "./review-queues.js";

export interface OutboxEntry {
  id: string;
  /** A queue to add the trace to, or "score" to write `score` on it. */
  kind: QueueKind | "score";
  traceId: string;
  score?: TraceScore;
  createdAt: string;
  attempts: number;
  lastError?: string;
  /** Not tried again before this time: waits grow after each failure. */
  nextAttemptAt?: string;
  /**
   * Set aside, never sent again: Langfuse refused the request itself (a 4xx
   * that is not 408, 425 or 429), or it failed MAX_OUTBOX_ATTEMPTS times. Kept
   * for the owner to look at, and counted in the health report.
   */
  rejectedAt?: string;
}

/** Sends of one entry before it is set aside. With the waits below, about two days. */
export const MAX_OUTBOX_ATTEMPTS = 50;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 60 * 60_000;

/** The wait after `attempts` failures: 30 s, 1 min, 2 min, ... up to an hour. */
export function outboxWaitMs(attempts: number): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.max(0, attempts - 1));
}

/** Langfuse said no to the request itself: sending it again cannot help. */
const refusedByLangfuse = (error: unknown) =>
  error instanceof HttpStatusError && !isRetryableStatus(error.status);

export interface OutboxLog {
  error(obj: object, msg: string): void;
}

/**
 * Where waiting entries are kept (roadmap 11a): a record file without a
 * database, Postgres with one. A flush claims the entries that are due
 * before sending them, so two servers never send the same entry at once.
 */
export interface OutboxRepository {
  /** Records the item, or finds the one already waiting (a newer score replaces the waiting one); its id. */
  enqueue(
    item: Pick<OutboxEntry, "kind" | "traceId" | "score">,
    newId: () => string,
    now: Date,
  ): Promise<string>;
  /** Entries due to be tried now, not set aside and not claimed by another flush; claims them. */
  claimDue(now: Date): Promise<OutboxEntry[]>;
  delivered(id: string): Promise<void>;
  /** Saves a failed try (attempts, error, next time or set aside) and releases the claim. */
  failed(entry: OutboxEntry): Promise<void>;
  /** Releases claimed entries not tried this time (Langfuse looked down). */
  release(ids: string[]): Promise<void>;
  waiting(id: string): Promise<boolean>;
  all(): Promise<OutboxEntry[]>;
}

/** The outbox in a record file (before 11a; still used without a database). */
export class JsonOutboxRepository implements OutboxRepository {
  public constructor(private readonly store: JsonRecordStore<OutboxEntry>) {}

  public async enqueue(
    item: Pick<OutboxEntry, "kind" | "traceId" | "score">,
    newId: () => string,
    now: Date,
  ) {
    const entries = await this.store.list();
    const existing = entries.find(
      (e) =>
        e.kind === item.kind &&
        e.traceId === item.traceId &&
        (item.score === undefined || e.score?.id === item.score.id),
    );
    if (existing) {
      if (item.score) {
        // A changed vote while the first is still waiting: send the latest only.
        await this.store.save(
          entries.map((e) => (e.id === existing.id ? { ...e, score: item.score } : e)),
        );
      }
      return existing.id;
    }
    const entry: OutboxEntry = { id: newId(), ...item, createdAt: now.toISOString(), attempts: 0 };
    await this.store.save([...entries, entry]);
    return entry.id;
  }

  public async claimDue(now: Date) {
    return (await this.store.list()).filter(
      (e) => !e.rejectedAt && (!e.nextAttemptAt || Date.parse(e.nextAttemptAt) <= now.getTime()),
    );
  }

  public async delivered(id: string) {
    await this.store.save((await this.store.list()).filter((e) => e.id !== id));
  }

  public async failed(entry: OutboxEntry) {
    await this.store.save((await this.store.list()).map((e) => (e.id === entry.id ? entry : e)));
  }

  public async release() {
    // One process with a serial queue: nothing was claimed in the file.
  }

  public async waiting(id: string) {
    return (await this.store.list()).some((e) => e.id === id);
  }

  public all() {
    return this.store.list();
  }
}

export class ReviewOutbox {
  private readonly serial = new SerialQueue();
  private readonly store: OutboxRepository;

  public constructor(
    private readonly options: {
      /** A record file (wrapped) or any OutboxRepository, e.g. Postgres. */
      store: JsonRecordStore<OutboxEntry> | OutboxRepository;
      queues: ReviewQueues;
      log: OutboxLog;
      newId: () => string;
      now?: () => Date;
    },
  ) {
    this.store =
      "claimDue" in options.store ? options.store : new JsonOutboxRepository(options.store);
  }

  /** Records the request, then tries to deliver everything waiting. Never throws for Langfuse's sake. */
  public async submit(kind: QueueKind, traceId: string): Promise<"delivered" | "waiting"> {
    return this.enqueue({ kind, traceId });
  }

  /** A score to write on a trace; a newer one for the same score id replaces a waiting older one. */
  public async submitScore(score: TraceScore): Promise<"delivered" | "waiting"> {
    return this.enqueue({ kind: "score", traceId: score.traceId, score });
  }

  private async enqueue(
    item: Pick<OutboxEntry, "kind" | "traceId" | "score">,
  ): Promise<"delivered" | "waiting"> {
    const id = await this.serial.run(() =>
      this.store.enqueue(item, this.options.newId, this.options.now?.() ?? new Date()),
    );
    await this.flush();
    return (await this.store.waiting(id)) ? "waiting" : "delivered";
  }

  /** How much is waiting to reach Langfuse, since when, and how much was set aside; for the health report. */
  public async backlog(): Promise<{ waiting: number; oldest: string | null; rejected: number }> {
    const entries = await this.store.all();
    const waiting = entries.filter((e) => !e.rejectedAt);
    const oldest = waiting.map((e) => e.createdAt).sort()[0] ?? null;
    return { waiting: waiting.length, oldest, rejected: entries.length - waiting.length };
  }

  /**
   * Tries each entry that is due, once. Delivered ones leave; failed ones
   * stay with the error and a later time to try again. The first failure
   * that says Langfuse is down ends the flush, so the rest wait for the
   * next one instead of each waiting out its own timeout.
   */
  public async flush(): Promise<void> {
    await this.serial.run(async () => {
      const now = this.options.now?.() ?? new Date();
      const due = await this.store.claimDue(now);
      const untried: string[] = [];
      let langfuseDown = false;
      for (const entry of due) {
        if (langfuseDown) {
          untried.push(entry.id);
          continue;
        }
        try {
          if (entry.kind === "score") {
            if (entry.score) await this.options.queues.addScore(entry.score);
          } else {
            await this.options.queues.addTrace(entry.kind, entry.traceId);
          }
          await this.store.delivered(entry.id);
        } catch (error) {
          const attempts = entry.attempts + 1;
          const lastError = error instanceof Error ? error.message : String(error);
          const setAside = refusedByLangfuse(error) || attempts >= MAX_OUTBOX_ATTEMPTS;
          langfuseDown ||= !refusedByLangfuse(error);
          await this.store.failed({
            ...entry,
            attempts,
            lastError,
            ...(setAside
              ? { rejectedAt: now.toISOString() }
              : { nextAttemptAt: new Date(now.getTime() + outboxWaitMs(attempts)).toISOString() }),
          });
          this.options.log.error(
            {
              alert: true,
              errorClass: setAside ? "review_queue_rejected" : "review_queue_unavailable",
              kind: entry.kind,
              traceId: entry.traceId,
              attempts,
              lastError,
            },
            setAside
              ? "Langfuse would not take this review request; set aside, not sent again"
              : "could not add the turn to the Langfuse review queue; kept and retried",
          );
        }
      }
      if (untried.length > 0) await this.store.release(untried);
    });
  }
}
