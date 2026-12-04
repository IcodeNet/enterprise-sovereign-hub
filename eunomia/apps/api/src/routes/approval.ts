import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalService } from "../approval/service.js";
import { authenticateRequest } from "../auth/auth.js";
import { realtimeEventBus } from "../realtime/event-bus.js";

const RequestApprovalBody = z.object({
  actionType: z.enum(["run_projection_simulation", "portfolio_spread"]),
  payload: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

const DecisionBody = z.object({
  decision: z.enum(["approved", "rejected"]),
});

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
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (request.user.role !== "reviewer") {
        return reply.status(403).send({ error: "reviewer role required" });
      }

      const params = z.object({ approvalId: z.string().uuid() }).safeParse(request.params);
      const parsed = DecisionBody.safeParse(request.body);
      if (params.success === false || parsed.success === false) {
        return reply.status(400).send({ error: "invalid request" });
      }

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
      // The customer's observability feed shows the reviewer's decision and its outcome.
      if (final) {
        realtimeEventBus.publish({
          type: "approval_decided",
          customerId: final.customerId,
          timestamp: new Date().toISOString(),
          message: `Reviewer ${parsed.data.decision} ${final.actionType} (${final.status})`,
        });
      }
      return reply.send(final);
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

      if (request.user.role !== "reviewer" && record.customerId !== request.user.customerId) {
        return reply.status(403).send({ error: "forbidden" });
      }

      return reply.send(record);
    },
  );
}
