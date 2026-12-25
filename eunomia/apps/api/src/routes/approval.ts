import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalService } from "../approval/service.js";
import type { ApprovalRecord } from "../approval/store.js";
import { authenticateRequest } from "../auth/auth.js";
import { realtimeEventBus } from "../realtime/event-bus.js";
import { canSeeRecord, roleCheck } from "../auth/permissions.js";

const RequestApprovalBody = z.object({
  actionType: z.enum(["run_projection_simulation", "portfolio_spread"]),
  payload: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

const DecisionBody = z.object({
  decision: z.enum(["approved", "rejected"]),
});

/**
 * What a decision call did, sent with the record as `outcome` so the reviewer
 * queue can say it in words instead of reading any 200 as "done" (review of
 * PR #213, point B2):
 * - `executed`: this call approved the request and it ran for the customer;
 * - `failed`: this call approved it, but it could not run (nothing was run);
 * - `rejected`: this call rejected it;
 * - `approved`: this call approved it and it has not finished running yet
 *   (`status` is `approved`, or `executing` while a server runs it);
 * - `expired`: it was past its expiry time, so it was neither approved nor rejected;
 * - `already_decided`: it was no longer waiting when this call came (someone,
 *   perhaps this reviewer earlier, had decided it), so this call changed nothing;
 *   `status` says how it stands.
 */
export type DecisionOutcome =
  | "executed"
  | "failed"
  | "rejected"
  | "approved"
  | "expired"
  | "already_decided";

/** What one decision call asked for, and whether its own write applied. */
export interface DecisionCall {
  /** What this call asked for. */
  decision: "approved" | "rejected";
  /**
   * Whether this call's own conditional write took the request out of
   * "pending" (to its decision, or to "expired"): `applied` from the approval
   * service's `decideWithResult`. The store applies one such write only, even
   * across several servers on one database, so exactly one call has it.
   */
  applied: boolean;
}

/** The statuses a decision can leave a request in, by what was asked for. */
const STATUSES_AFTER: Record<DecisionCall["decision"], readonly ApprovalRecord["status"][]> = {
  rejected: ["rejected"],
  // Approved, then run: it may read executing, executed or failed when the answer is built.
  approved: ["approved", "executing", "executed", "failed"],
};

/**
 * The outcome of one decision call, and whether this call made the change
 * (`madeByThisCall`, which decides whether the customer's live feed is told of
 * the decision).
 *
 * A decision is this call's only when its own conditional write applied
 * (`applied`; review of PR #225: timestamps and a read made beforehand cannot
 * tell two servers' calls apart, the write can). An applied decision reads as
 * what the stored record now says (an approve may already have run). Anything
 * else is `already_decided`, with the record saying how it stands. `expired`
 * is told to every caller (it is too late either way), but only the call
 * whose write marked it expired is credited.
 */
export function decisionResult(
  record: ApprovalRecord,
  call: DecisionCall,
): { outcome: DecisionOutcome; madeByThisCall: boolean } {
  if (record.status === "expired") return { outcome: "expired", madeByThisCall: call.applied };
  if (!call.applied || !STATUSES_AFTER[call.decision].includes(record.status)) {
    return { outcome: "already_decided", madeByThisCall: false };
  }
  const outcome: DecisionOutcome =
    record.status === "executing" ? "approved" : (record.status as DecisionOutcome);
  return { outcome, madeByThisCall: true };
}

/** The outcome alone; see decisionResult. */
export function decisionOutcome(record: ApprovalRecord, call: DecisionCall): DecisionOutcome {
  return decisionResult(record, call).outcome;
}

/**
 * Whether a decision call tells the customer's live feed, and in which words
 * (review of PR #225: a run finished on a retry is still told):
 * - the call that made the decision tells it (`madeByThisCall`);
 * - the call that finished running an approved request (`completed`) tells
 *   that too, even if its decision did not apply: after a store failure, a
 *   retry finds the request approved, runs it, and is the only call that
 *   can say so;
 * - a repeated decision that changed nothing and ran nothing tells nothing;
 * - the call that made an approve but lost the run to another call
 *   (`runTakenElsewhere`: it tried to run the request and another call had
 *   claimed it) tells nothing, because the call that finishes the run tells
 *   it (issue #230: before, the feed could get "approved … (executing)" and
 *   then "approved … (executed)").
 * A finished run was approved, so its line says "approved" whatever the
 * retrying call asked for. Returns null when nothing is told.
 *
 * The feed is best effort: the event bus reaches only the customer's
 * connection to the same server, so a line sent by another server is not
 * seen there, and a run whose result could not be recorded tells nothing.
 */
export function decisionAnnouncement(
  record: ApprovalRecord,
  call: {
    decision: "approved" | "rejected";
    madeByThisCall: boolean;
    completed: boolean;
    runTakenElsewhere?: boolean;
  },
): string | null {
  if (!call.madeByThisCall && !call.completed) return null;
  if (call.runTakenElsewhere === true && !call.completed) return null;
  const decision = call.madeByThisCall ? call.decision : "approved";
  return `Reviewer ${decision} ${record.actionType} (${record.status})`;
}

/**
 * The fields of a stored approval that only the server uses, so no answer
 * sends them (issue #234): `executionClaimId` is the random id of the server
 * running the action, and `executionStartedAt` the time it claimed it (both
 * internal; the runbook reads them from the database, not from an answer).
 */
const INTERNAL_APPROVAL_FIELDS = ["executionClaimId", "executionStartedAt"] as const;

/** An approval as the API sends it: the stored record without its internal claim fields. */
export type PublicApprovalView = Omit<ApprovalRecord, (typeof INTERNAL_APPROVAL_FIELDS)[number]>;

/** The record to send in an answer: a copy without the internal claim fields. */
export function publicApprovalView(record: ApprovalRecord): PublicApprovalView {
  const { executionClaimId: _claimId, executionStartedAt: _claimedAt, ...view } = record;
  return view;
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  approvalService: ApprovalService,
): void {
  app.post("/v1/approvals/request", { preHandler: authenticateRequest }, async (request, reply) => {
    const parsed = RequestApprovalBody.safeParse(request.body);
    if (parsed.success === false) {
      return reply.status(400).send({ error: "invalid request", issues: parsed.error.issues });
    }

    const record = await approvalService.createPending({
      customerId: request.user.customerId,
      actionType: parsed.data.actionType,
      payload: parsed.data.payload,
      idempotencyKey: parsed.data.idempotencyKey ?? randomUUID(),
    });

    return reply.send({
      approvalId: record.approvalId,
      status: record.status,
      expiresAt: record.expiresAt,
      idempotencyKey: record.idempotencyKey,
    });
  });

  app.post(
    "/v1/approvals/:approvalId/decision",
    { preHandler: [authenticateRequest, roleCheck("approval.decide")] },
    async (request, reply) => {
      const params = z.object({ approvalId: z.string().uuid() }).safeParse(request.params);
      const parsed = DecisionBody.safeParse(request.body);
      if (params.success === false || parsed.success === false) {
        return reply.status(400).send({ error: "invalid request" });
      }

      const decided = await approvalService.decideWithResult({
        approvalId: params.data.approvalId,
        decision: parsed.data.decision,
        decidedBy: request.user.customerId,
      });
      if (decided.record === null) {
        return reply.status(404).send({ error: "approval not found" });
      }

      // Any call that finds the request approved tries to run it (so a retry
      // after a store failure finishes the run); the service lets one run it.
      let final: ApprovalRecord | null = decided.record;
      let completed = false;
      let runTakenElsewhere = false;
      if (final.status === "approved") {
        const ran = await approvalService.executeOnce(final.approvalId);
        final = ran.record;
        completed = ran.completed;
        // This call tried to run it and did not record a finished run: either
        // another call claimed it first, or this call claimed and ran it but
        // its result write was refused (the request no longer held this
        // call's claim). Either way this call does not tell the feed.
        runTakenElsewhere = !ran.completed;
      }
      if (!final) return reply.status(404).send({ error: "approval not found" });
      const { outcome, madeByThisCall } = decisionResult(final, {
        decision: parsed.data.decision,
        applied: decided.applied,
      });
      // The customer's observability feed shows the reviewer's decision and its
      // outcome once: from the call that made it, or, when another call took
      // the run, from the call that finished it; a repeated click that changed
      // nothing sends nothing (decisionAnnouncement). Best effort: the event
      // bus reaches only this server's subscribers.
      const message = decisionAnnouncement(final, {
        decision: parsed.data.decision,
        madeByThisCall,
        completed,
        runTakenElsewhere,
      });
      if (message !== null) {
        realtimeEventBus.publish({
          type: "approval_decided",
          customerId: final.customerId,
          timestamp: new Date().toISOString(),
          message,
        });
      }
      return reply.send({ ...publicApprovalView(final), outcome });
    },
  );

  app.get(
    "/v1/approvals/:approvalId",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      const params = z.object({ approvalId: z.string().uuid() }).safeParse(request.params);
      if (params.success === false) {
        return reply.status(400).send({ error: "invalid approval id" });
      }

      const record = await approvalService.get(params.data.approvalId);
      // Another customer's approval answers exactly like a missing one (404,
      // "not found"), never 403 ("forbidden"), so a caller cannot tell that
      // a record with that id exists (doc 24, G7). A reviewer still sees
      // every customer's (canSeeRecord).
      if (record === null || !canSeeRecord(request.user, record.customerId)) {
        return reply.status(404).send({ error: "approval not found" });
      }

      return reply.send(publicApprovalView(record));
    },
  );
}
