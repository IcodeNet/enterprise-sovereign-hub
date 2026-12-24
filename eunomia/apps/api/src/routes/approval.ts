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

/**
 * The outcome of one decision call. `askedAt` is when the call started: the
 * decision is this call's only if the record names this reviewer as the one
 * who decided, at or after that time. An earlier decision (another reviewer's,
 * or this reviewer's from a list read before) is `already_decided`.
 */
export function decisionOutcome(
  record: ApprovalRecord,
  reviewerId: string,
  askedAt: number,
): DecisionOutcome {
  if (record.status === "expired") return "expired";
  const decidedNow =
    record.decidedBy === reviewerId &&
    record.decidedAt !== undefined &&
    Date.parse(record.decidedAt) >= askedAt;
  if (!decidedNow || record.status === "pending") return "already_decided";
  return record.status;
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

      const askedAt = Date.now();
      const decided = await approvalService.decide({
        approvalId: params.data.approvalId,
        decision: parsed.data.decision,
        decidedBy: request.user.customerId,
      });

      if (decided === null) {
        return reply.status(404).send({ error: "approval not found" });
      }

      const final =
        decided.status === "approved"
          ? await approvalService.executeIfApproved(decided.approvalId)
          : decided;
      if (!final) return reply.status(404).send({ error: "approval not found" });
      const outcome = decisionOutcome(final, request.user.customerId, askedAt);
      // The customer's observability feed shows the reviewer's decision and its
      // outcome, only when this call made one: a late second click must not read
      // "Reviewer rejected … (executed)".
      if (outcome !== "already_decided") {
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
