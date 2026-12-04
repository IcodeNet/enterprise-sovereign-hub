/**
 * POST /v1/feedback: a customer's thumbs up or down on one of their own
 * turns (roadmap 17b). Scoped like a review request: the trace must belong
 * to the signed-in customer, so nobody can vote on someone else's answer.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import { FEEDBACK_REASONS, type FeedbackService } from "../review/feedback.js";
import type { TraceService } from "../trace/service.js";

const FeedbackBody = z
  .object({
    traceId: z.string().uuid(),
    rating: z.enum(["up", "down"]),
    reason: z.enum(FEEDBACK_REASONS).optional(),
    comment: z.string().trim().min(1).max(500).optional(),
  })
  // A reason explains a thumbs-down; with a thumbs-up it is a malformed request.
  .refine((body) => body.rating === "down" || body.reason === undefined);

export function registerFeedbackRoutes(
  app: FastifyInstance,
  feedback: FeedbackService,
  traceService: TraceService,
): void {
  app.post("/v1/feedback", { preHandler: authenticateRequest }, async (request, reply) => {
    const parsed = FeedbackBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid request" });
    const owned = await traceService.belongsToCustomer(
      parsed.data.traceId,
      request.user.customerId,
    );
    if (!owned) return reply.status(404).send({ error: "trace not found for customer scope" });
    await feedback.submit({ customerId: request.user.customerId, ...parsed.data });
    return reply.status(200).send({ recorded: true });
  });
}
