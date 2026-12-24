/**
 * The reviewer queue's answer (E09, issue #10; doc 23, section 3, item 5,
 * docs/industrialisation/23-e09-admin-portal-inventory.md): what waits for a
 * reviewer, in two lists.
 *
 * - **Approvals waiting for a decision**: requests whose status is "pending"
 *   and whose expiry time has not passed (an expired request can no longer
 *   be approved, approval/service.ts). Oldest first.
 * - **Open challenges**: disputes of a reply whose status is "open" or
 *   "in_review" (not "closed"). Oldest first.
 *
 * **Field by field.** Each entry is copied from an explicit list
 * (APPROVAL_FIELDS, CHALLENGE_FIELDS), never as the stored record. Of an
 * approval's payload only two things are kept: the customer's own words
 * (`payload.message`, cut to REQUEST_TEXT_LIMIT characters) and whether a
 * consent was recorded. The idempotency key (which carries the message text
 * encoded) and the consent record itself are left out; a reviewer who needs
 * the whole record reads it with GET /v1/approvals/:approvalId, as today.
 *
 * It only reads. Deciding stays on the existing routes and their role
 * checks: POST /v1/approvals/:approvalId/decision (`approval.decide`) and
 * PATCH /v1/challenges/:challengeId/status (`challenge.setStatus`).
 */
import type { ApprovalRecord, PendingApprovalList } from "../approval/store.js";
import type { ChallengeRecord } from "../challenge/store.js";

/**
 * The route that serves this answer. Served with developer tools on or off, for
 * the staff page /admin (the owner's decision, 24 December 2026; doc 23, section 3,
 * items 5 and 9); reviewers only either way.
 */
export const REVIEW_QUEUE_ROUTE = "GET /v1/dev/review-queue";

/** The decision route the queue's approval buttons call (`approval.decide`); always registered. */
export const APPROVAL_DECISION_ROUTE = "POST /v1/approvals/:approvalId/decision";

/** The route the queue's challenge status buttons call (`challenge.setStatus`); always registered. */
export const CHALLENGE_STATUS_ROUTE = "PATCH /v1/challenges/:challengeId/status";

/** At most this many entries in each list; the answer says when there are more. */
export const QUEUE_LIMIT = 100;

/** The customer's words of a request are cut to this many characters, so one long message cannot fill the panel. */
export const REQUEST_TEXT_LIMIT = 500;

/** One approval waiting for a reviewer. */
export interface QueuedApproval {
  /** The id POST /v1/approvals/:approvalId/decision takes. Not a secret. */
  approvalId: string;
  /** The short reference the customer was shown ("Reference …"): the id's first 8 characters. */
  reference: string;
  customerId: string;
  actionType: string;
  createdAt: string;
  expiresAt: string;
  /** The customer's own words, cut to REQUEST_TEXT_LIMIT characters; null when the request carried none. */
  requestText: string | null;
  /** Whether the request carries a recorded consent (a portfolio spread needs one). */
  consentRecorded: boolean;
}

/** One challenge not yet closed. */
export interface QueuedChallenge {
  /** The id PATCH /v1/challenges/:challengeId/status takes. Not a secret. */
  challengeId: string;
  /** What the customer quotes if they get in touch (challengeRef below). */
  reference: string;
  customerId: string;
  /** The turn the customer disputes. */
  traceId: string;
  reason: string;
  requestedAction: string;
  status: string;
  details: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The fields of each approval in the answer, in order: the allowlist. A test pins every entry to exactly these. */
export const APPROVAL_FIELDS = [
  "approvalId",
  "reference",
  "customerId",
  "actionType",
  "createdAt",
  "expiresAt",
  "requestText",
  "consentRecorded",
] as const satisfies ReadonlyArray<keyof QueuedApproval>;

/** The fields of each challenge in the answer, in order: the allowlist. */
export const CHALLENGE_FIELDS = [
  "challengeId",
  "reference",
  "customerId",
  "traceId",
  "reason",
  "requestedAction",
  "status",
  "details",
  "createdAt",
  "updatedAt",
] as const satisfies ReadonlyArray<keyof QueuedChallenge>;

export interface ReviewQueueView {
  approvals: { items: QueuedApproval[]; more: boolean };
  challenges: { items: QueuedChallenge[]; more: boolean };
}

/** Where the queue is read from: the approvals store and every challenge (a reviewer's list). */
export interface ReviewQueueSources {
  approvals: PendingApprovalList;
  challenges: { listAll(): Promise<ChallengeRecord[]> };
  now?: () => Date;
}

/**
 * The reference the customer was given for a challenge: the same rule as
 * challengeReference in routes/challenge.ts (a test checks they agree). It is
 * not imported from there, because that file loads the sign-in setup, and
 * the Policy Studio's view (which names this file's route) must not.
 */
export function challengeRef(challengeId: string): string {
  return challengeId.replaceAll("-", "").slice(0, 8).toUpperCase();
}

/** Text cut to `limit` characters, with "…" when something was cut. */
export function cutText(text: string, limit: number): string {
  const chars = [...text];
  return chars.length <= limit ? text : `${chars.slice(0, limit).join("")}…`;
}

/** One approval, copied field by field (APPROVAL_FIELDS). */
export function queuedApproval(record: ApprovalRecord): QueuedApproval {
  const message = record.payload?.message;
  const consent = record.payload?.consent;
  return {
    approvalId: record.approvalId,
    reference: record.approvalId.slice(0, 8),
    customerId: record.customerId,
    actionType: record.actionType,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    requestText:
      typeof message === "string" && message.trim() !== ""
        ? cutText(message, REQUEST_TEXT_LIMIT)
        : null,
    consentRecorded: typeof consent === "object" && consent !== null,
  };
}

/** One challenge, copied field by field (CHALLENGE_FIELDS). */
export function queuedChallenge(record: ChallengeRecord): QueuedChallenge {
  return {
    challengeId: record.challengeId,
    reference: challengeRef(record.challengeId),
    customerId: record.customerId,
    traceId: record.traceId,
    reason: record.reason,
    requestedAction: record.requestedAction,
    status: record.status,
    details:
      typeof record.details === "string" && record.details.trim() !== ""
        ? cutText(record.details, REQUEST_TEXT_LIMIT)
        : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** Oldest first; the id breaks a tie so the order never changes between reads. */
function byCreated<T extends { createdAt: string }>(id: (item: T) => string) {
  return (a: T, b: T) =>
    a.createdAt === b.createdAt
      ? id(a) < id(b)
        ? -1
        : id(a) > id(b)
          ? 1
          : 0
      : a.createdAt < b.createdAt
        ? -1
        : 1;
}

/** The queue: approvals waiting for a decision and challenges not yet closed. */
export async function reviewQueueView(sources: ReviewQueueSources): Promise<ReviewQueueView> {
  const nowIso = (sources.now?.() ?? new Date()).toISOString();
  // One more than the limit is read, only to say whether there are more.
  const [pending, challenges] = await Promise.all([
    sources.approvals.listPending(nowIso, QUEUE_LIMIT + 1),
    sources.challenges.listAll(),
  ]);
  const approvals = pending
    .filter((r) => r.status === "pending" && r.expiresAt > nowIso)
    .sort(byCreated((r) => r.approvalId));
  const open = challenges
    .filter((r) => r.status !== "closed")
    .sort(byCreated((r) => r.challengeId));
  return {
    approvals: {
      items: approvals.slice(0, QUEUE_LIMIT).map(queuedApproval),
      more: approvals.length > QUEUE_LIMIT,
    },
    challenges: {
      items: open.slice(0, QUEUE_LIMIT).map(queuedChallenge),
      more: open.length > QUEUE_LIMIT,
    },
  };
}
