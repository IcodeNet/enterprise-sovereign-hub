import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalService } from "../approval/service.js";
import type { ApprovalRecord } from "../approval/store.js";
import { authenticateRequest } from "../auth/auth.js";
import { realtimeEventBus } from "../realtime/event-bus.js";
import { canSeeRecord, roleCheck } from "../auth/permissions.js";
import { SerialQueue } from "../shared/serial-queue.js";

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
 * - `approved`: this call approved it and it has not run yet;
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

/** What one decision call asked for, and what it saw just before deciding. */
export interface DecisionCall {
  /** The signed-in reviewer's id, as the decision route records it in `decidedBy`. */
  reviewerId: string;
  /** What this call asked for. */
  decision: "approved" | "rejected";
  /** When this call started (milliseconds since 1970, this server's clock). */
  askedAt: number;
  /**
   * Whether the request was still waiting ("pending") when this call read it,
   * inside the route's one-at-a-time decision step, just before deciding. A
   * call that found it already decided (or expired) changed nothing.
   */
  wasPending: boolean;
}

/** The statuses a decision can leave a request in, by what was asked for. */
const STATUSES_AFTER: Record<DecisionCall["decision"], readonly ApprovalRecord["status"][]> = {
  rejected: ["rejected"],
  // Approved, then run: it may already read executed or failed when the answer is built.
  approved: ["approved", "executed", "failed"],
};

/**
 * The outcome of one decision call, and whether this call made the change.
 * `madeByThisCall` decides whether the customer's live feed is told: exactly
 * one call is credited with a decision, so the feed gets one line.
 *
 * A decision is this call's only when all of these hold (review of PR #213,
 * points B2 and N2):
 * - the request was still waiting when this call read it, inside the route's
 *   one-at-a-time decision step (`wasPending`): a second call from the same
 *   reviewer, sent while the first was still being decided, finds it decided;
 * - the record names this reviewer as the decider, at or after the moment the
 *   call started (another reviewer's decision, or an older one, is not this
 *   call's);
 * - the stored status is one this call's own decision leads to (`rejected`
 *   for a reject; `approved`, `executed` or `failed` for an approve), so an
 *   answer never claims a decision this call did not ask for.
 * Anything else is `already_decided`, with the record saying how it stands.
 * `expired` is told to every caller (it is too late either way), but only the
 * call that found it waiting and marked it expired is credited.
 */
export function decisionResult(
  record: ApprovalRecord,
  call: DecisionCall,
): { outcome: DecisionOutcome; madeByThisCall: boolean } {
  if (record.status === "expired") return { outcome: "expired", madeByThisCall: call.wasPending };
  const madeByThisCall =
    call.wasPending &&
    record.decidedBy === call.reviewerId &&
    record.decidedAt !== undefined &&
    Date.parse(record.decidedAt) >= call.askedAt &&
    STATUSES_AFTER[call.decision].includes(record.status);
  if (!madeByThisCall || record.status === "pending") {
    return { outcome: "already_decided", madeByThisCall: false };
  }
  return { outcome: record.status, madeByThisCall: true };
}

/** The outcome alone; see decisionResult. */
export function decisionOutcome(record: ApprovalRecord, call: DecisionCall): DecisionOutcome {
  return decisionResult(record, call).outcome;
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  approvalService: ApprovalService,
): void {
  /**
   * The decision step (read, then decide) runs one call at a time in this
   * server, so a call can tell whether the request was still waiting just
   * before it decided (`wasPending`). Running it happens afterwards, outside
   * this step. The approval service keeps its own queue and rules unchanged.
   */
  const decisionStep = new SerialQueue();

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

      const askedAt = Date.now();
      const reviewerId = request.user.customerId;
      const { decided, wasPending } = await decisionStep.run(async () => {
        const before = await approvalService.get(params.data.approvalId);
        if (before === null) return { decided: null, wasPending: false };
        return {
          decided: await approvalService.decide({
            approvalId: params.data.approvalId,
            decision: parsed.data.decision,
            decidedBy: reviewerId,
          }),
          wasPending: before.status === "pending",
        };
      });

      if (decided === null) {
        return reply.status(404).send({ error: "approval not found" });
      }

      const final =
        decided.status === "approved"
          ? await approvalService.executeIfApproved(decided.approvalId)
          : decided;
      if (!final) return reply.status(404).send({ error: "approval not found" });
      const { outcome, madeByThisCall } = decisionResult(final, {
        reviewerId,
        decision: parsed.data.decision,
        askedAt,
        wasPending,
      });
      // The customer's observability feed shows the reviewer's decision and its
      // outcome, only from the one call that made it: a second click, even one sent
      // at the same time by the same reviewer, sends no "Reviewer … decided" line.
      if (madeByThisCall) {
        realtimeEventBus.publish({
          type: "approval_decided",
          customerId: final.customerId,
          timestamp: new Date().toISOString(),
          message: `Reviewer ${parsed.data.decision} ${final.actionType} (${final.status})`,
        });
      }
      return reply.send({ ...final, outcome });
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
      if (record === null) {
        return reply.status(404).send({ error: "approval not found" });
      }

      if (!canSeeRecord(request.user, record.customerId)) {
        return reply.status(403).send({ error: "forbidden" });
      }

      return reply.send(record);
    },
  );
}
