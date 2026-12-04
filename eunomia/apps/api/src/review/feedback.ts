/**
 * Thumbs up / down on a reply (roadmap 17b, owner decisions 2026-11-04).
 * Each vote is kept locally (the latest vote per customer and turn wins),
 * then written to Langfuse as the "customer_feedback" score on the turn's
 * trace (1 helpful, 0 not), always under the same score id, so a changed vote
 * updates the score instead of adding a second one. Every thumbs-down, and a
 * 10% sample of thumbs-up, also goes to the "Customer feedback" queue for a
 * person to check. Delivery goes through the outbox, so a Langfuse outage
 * loses nothing.
 *
 * Roadmap 10: after a thumbs-down the customer may say why, from a short
 * list matching the reviewer's verdicts, so the queue shows what they meant.
 * It is the "customer_feedback_reason" score (categorical, one id per turn);
 * a vote changed to thumbs-up sets it to "none", so an old reason never
 * stands beside a helpful vote. A repeated vote (adding a reason) does not
 * queue the turn a second time.
 */
import { createHash } from "node:crypto";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { SerialQueue } from "../shared/serial-queue.js";
import { maskText } from "../trace/trace-mask.js";
import type { ReviewOutbox } from "./review-outbox.js";

export type Rating = "up" | "down";

/** Why a thumbs-down, as the customer is offered it (labels in the web app). */
export const FEEDBACK_REASONS = ["wrong_figure", "not_answered", "unclear", "other"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export interface FeedbackRecord {
  customerId: string;
  traceId: string;
  rating: Rating;
  reason?: FeedbackReason;
  comment?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where votes are kept: the latest vote per customer and turn. A file in
 * development and tests; Postgres when EUNOMIA_DATABASE_URL is set (roadmap
 * 11a), next to the conversation the vote is about.
 */
export interface FeedbackStore {
  /** Keeps this vote as the customer's vote on the turn; returns the one it replaced, if any. */
  upsert(record: Omit<FeedbackRecord, "createdAt">): Promise<FeedbackRecord | null>;
}

/** Votes in a JSON record file (the store before 11a; still used without a database). */
export class JsonFeedbackStore implements FeedbackStore {
  private readonly serial = new SerialQueue();

  public constructor(private readonly store: JsonRecordStore<FeedbackRecord>) {}

  public async upsert(input: Omit<FeedbackRecord, "createdAt">): Promise<FeedbackRecord | null> {
    return this.serial.run(async () => {
      const records = await this.store.list();
      const index = records.findIndex(
        (r) => r.customerId === input.customerId && r.traceId === input.traceId,
      );
      const record: FeedbackRecord = {
        ...input,
        createdAt: index >= 0 ? records[index]!.createdAt : input.updatedAt,
      };
      await this.store.save(
        index >= 0 ? records.map((r, i) => (i === index ? record : r)) : [...records, record],
      );
      return index >= 0 ? records[index]! : null;
    });
  }
}

/** One thumbs-up in ten is checked too, chosen from the trace id, so the same vote is always in or out. */
export function sampledForReview(traceId: string): boolean {
  return createHash("sha256").update(traceId).digest()[0]! % 10 === 0;
}

export class FeedbackService {
  public constructor(
    private readonly options: {
      /** A record file (wrapped) or any FeedbackStore, e.g. Postgres. */
      store: FeedbackStore | JsonRecordStore<FeedbackRecord>;
      outbox: ReviewOutbox | null;
      now?: () => Date;
    },
  ) {}

  public async submit(input: {
    customerId: string;
    traceId: string;
    rating: Rating;
    reason?: FeedbackReason;
    comment?: string;
  }): Promise<{ queued: boolean }> {
    const now = (this.options.now?.() ?? new Date()).toISOString();
    const reason = input.rating === "down" ? input.reason : undefined;
    const store: FeedbackStore =
      "upsert" in this.options.store
        ? this.options.store
        : new JsonFeedbackStore(this.options.store);
    const previous = await store.upsert({
      customerId: input.customerId,
      traceId: input.traceId,
      rating: input.rating,
      ...(reason ? { reason } : {}),
      ...(input.comment ? { comment: input.comment } : {}),
      updatedAt: now,
    });

    const outbox = this.options.outbox;
    if (!outbox) return { queued: false };
    await outbox.submitScore({
      id: `customer-feedback-${input.traceId}`,
      traceId: input.traceId,
      name: "customer_feedback",
      value: input.rating === "up" ? 1 : 0,
      dataType: "BOOLEAN",
      // Score comments go straight to Langfuse, not through the span masking, so mask here.
      ...(input.comment ? { comment: maskText(input.comment) } : {}),
    });
    if (reason || previous?.reason) {
      await outbox.submitScore({
        id: `customer-feedback-reason-${input.traceId}`,
        traceId: input.traceId,
        name: "customer_feedback_reason",
        value: reason ?? "none",
        dataType: "CATEGORICAL",
      });
    }
    const queued = input.rating === "down" || sampledForReview(input.traceId);
    if (queued && previous?.rating !== input.rating) await outbox.submit("feedback", input.traceId);
    return { queued };
  }
}
