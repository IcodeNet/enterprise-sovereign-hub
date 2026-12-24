/**
 * The reviewer queue's data (GET /v1/dev/review-queue; E09, issue #10; doc
 * 23, section 3, item 5) and the plain words it is shown in.
 *
 * Two lists: **approvals** (a customer's request the assistant may not run
 * until a reviewer approves it, for example spreading their savings) still
 * waiting for a decision, and **challenges** (a customer's dispute of a
 * reply) not yet closed. A reviewer decides from the panel; the decision goes
 * to the API's existing routes, which check the reviewer role themselves.
 */
import { closingTime } from "./settings-panel";

export type QueuedApproval = {
  approvalId: string;
  reference: string;
  customerId: string;
  actionType: string;
  createdAt: string;
  expiresAt: string;
  requestText: string | null;
  consentRecorded: boolean;
};

export type QueuedChallenge = {
  challengeId: string;
  reference: string;
  customerId: string;
  traceId: string;
  reason: string;
  requestedAction: string;
  status: string;
  details: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReviewQueueView = {
  approvals: { items: QueuedApproval[]; more: boolean };
  challenges: { items: QueuedChallenge[]; more: boolean };
};

/** Where approvals and challenges are described (the E09 inventory, section 1.1). */
export const REVIEW_QUEUE_INVENTORY_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/industrialisation/23-e09-admin-portal-inventory.md#11-admin-and-operator-surfaces-in-the-web-app";

/** How many entries the server sends in each list at most (QUEUE_LIMIT in apps/api/src/admin/review-queue-view.ts). */
export const QUEUE_LIMIT = 100;

const ACTION_WORDS: Record<string, string> = {
  portfolio_spread:
    "portfolio_spread (sketch how the customer's savings could be spread across their accounts; runs once approved)",
  run_projection_simulation:
    "run_projection_simulation (a savings projection; it cannot run yet, so an approval ends as failed)",
};

/** An approval's action id with what approving it does. */
export function actionWords(actionType: string): string {
  return ACTION_WORDS[actionType] ?? `${actionType} (not described here yet)`;
}

const REASON_WORDS: Record<string, string> = {
  "incorrect-data": "incorrect-data (the customer says the reply's figures are wrong)",
  "missing-context": "missing-context (the customer says the reply left something out)",
  "needs-human-review": "needs-human-review (the customer asks a person to check the reply)",
  "policy-concern": "policy-concern (the customer thinks the reply broke a rule)",
  other: "other (see the customer's details)",
};

/** A challenge's reason id with its meaning. */
export function reasonWords(reason: string): string {
  return REASON_WORDS[reason] ?? `${reason} (not described here yet)`;
}

const REQUESTED_WORDS: Record<string, string> = {
  explain: "explain (the customer wants the reply explained)",
  correct: "correct (the customer wants the reply corrected)",
  "human-review": "human-review (the customer wants a person to review it)",
};

/** What the customer asked for, with its meaning. */
export function requestedActionWords(action: string): string {
  return REQUESTED_WORDS[action] ?? `${action} (not described here yet)`;
}

const STATUS_WORDS: Record<string, string> = {
  open: "open (nobody has picked it up yet)",
  in_review: "in_review (a reviewer is looking at it)",
  closed: "closed (dealt with)",
};

/** A challenge's status id with its meaning. */
export function challengeStatusWords(status: string): string {
  return STATUS_WORDS[status] ?? `${status} (not described here yet)`;
}

/** The status moves a reviewer may make from the panel, given a challenge's status now. */
export function nextChallengeStatuses(status: string): Array<"in_review" | "closed"> {
  return status === "open" ? ["in_review", "closed"] : status === "in_review" ? ["closed"] : [];
}

/** The button's words for a status move. */
export function statusMoveLabel(status: "in_review" | "closed"): string {
  return status === "in_review" ? "Mark as in review" : "Close";
}

export type Row = { id: string; label: string; value: string };

/** An approval's fields, each with its label, in the order shown. */
export function approvalRows(item: QueuedApproval): Row[] {
  return [
    { id: "action", label: "Action", value: actionWords(item.actionType) },
    { id: "customer", label: "Customer id", value: item.customerId },
    {
      id: "request",
      label: "The customer's words",
      value: item.requestText ?? "none recorded with the request",
    },
    {
      id: "consent",
      label: "Consent",
      value: item.consentRecorded
        ? "recorded: the customer ticked the consent card"
        : "none recorded with the request",
    },
    { id: "created", label: "Asked", value: closingTime(item.createdAt) },
    {
      id: "expires",
      label: "Expires",
      value: `${closingTime(item.expiresAt)}; after that it can no longer be approved`,
    },
    {
      id: "id",
      label: "Approval id (not a secret)",
      value: `${item.approvalId}; the customer was shown "Reference ${item.reference}"`,
    },
  ];
}

/** A challenge's fields, each with its label, in the order shown. */
export function challengeRows(item: QueuedChallenge): Row[] {
  return [
    { id: "status", label: "Status", value: challengeStatusWords(item.status) },
    { id: "reason", label: "Reason", value: reasonWords(item.reason) },
    { id: "requested", label: "Asked for", value: requestedActionWords(item.requestedAction) },
    { id: "customer", label: "Customer id", value: item.customerId },
    { id: "details", label: "The customer's words", value: item.details ?? "none given" },
    { id: "created", label: "Raised", value: closingTime(item.createdAt) },
    { id: "updated", label: "Last changed", value: closingTime(item.updatedAt) },
    {
      id: "trace",
      label: "Turn id (trace)",
      // The staff page has no trace viewer; the docs' route to a turn is the server's log (docs/partner-quick-start.md).
      value: `${item.traceId}; to see the reply, give this trace id to whoever runs the server's traces: the API's log line for the turn ("chat turn served") carries the same id as traceId. That line is written only for a turn that got an answer: a turn that failed has none`,
    },
    {
      id: "id",
      label: "Challenge id (not a secret)",
      value: `${item.challengeId}; the customer quotes "${item.reference}"`,
    },
  ];
}

/** "2 approvals wait for a decision", "No approval waits…", and so on, with the cap said. */
export function approvalsSummary(view: ReviewQueueView): string {
  const n = view.approvals.items.length;
  if (n === 0) return "No approval waits for a decision.";
  const more = view.approvals.more ? ` (the oldest ${QUEUE_LIMIT} shown; there are more)` : "";
  return `${n} ${n === 1 ? "approval waits" : "approvals wait"} for a decision, oldest first${more}.`;
}

export function challengesSummary(view: ReviewQueueView): string {
  const n = view.challenges.items.length;
  if (n === 0) return "No challenge is open.";
  const more = view.challenges.more ? ` (the oldest ${QUEUE_LIMIT} shown; there are more)` : "";
  return `${n} ${n === 1 ? "challenge is" : "challenges are"} not yet closed, oldest first${more}.`;
}

export function reviewQueueErrorMessage(status: number): string {
  if (status === 403)
    return "The reviewer queue is for reviewers: sign in with a reviewer profile to see what waits for a decision.";
  if (status === 404)
    return "The reviewer queue is not served by this server (its API is older than the staff page's reviewer queue).";
  if (status === 503)
    return "The reviewer queue could not be read just now (HTTP 503). Try again shortly.";
  return `The reviewer queue could not be read (HTTP ${status}).`;
}

/**
 * A decision the reviewer is about to make. `reference` and `customerId` are
 * only for the confirmation question, so it names the entry being decided.
 */
export type Decision =
  | {
      kind: "approval";
      id: string;
      reference: string;
      customerId: string;
      decision: "approved" | "rejected";
    }
  | {
      kind: "challenge";
      id: string;
      reference: string;
      customerId: string;
      status: "in_review" | "closed";
    };

/** The request a decision sends: the web route, its method and its body. */
export function decisionRequest(
  decision: Decision,
  routes: {
    approvalDecision: (id: string) => string;
    challengeStatus: (id: string) => string;
  },
): { url: string; method: "POST" | "PATCH"; body: string } {
  return decision.kind === "approval"
    ? {
        url: routes.approvalDecision(decision.id),
        method: "POST",
        body: JSON.stringify({ decision: decision.decision }),
      }
    : {
        url: routes.challengeStatus(decision.id),
        method: "PATCH",
        body: JSON.stringify({ status: decision.status }),
      };
}

/** What the reviewer is asked before a decision is sent, so one click never decides. */
export function confirmQuestion(decision: Decision): string {
  const whose = `for customer ${decision.customerId}`;
  if (decision.kind === "approval")
    return decision.decision === "approved"
      ? `Approve request reference ${decision.reference} ${whose}? It runs for the customer straight away, and cannot be undone here.`
      : `Reject request reference ${decision.reference} ${whose}? The customer is told it was not approved.`;
  return decision.status === "closed"
    ? `Close challenge ${decision.reference} ${whose}? It leaves the queue. The customer is not told, and any reviewer note already written is kept (the page adds none).`
    : `Mark challenge ${decision.reference} ${whose} as in review?`;
}
