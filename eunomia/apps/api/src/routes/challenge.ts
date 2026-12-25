import type { ReviewOutbox } from "../review/review-outbox.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ChallengeService } from "../challenge/service.js";
import {
  CHALLENGE_REASON_OPTIONS,
  CHALLENGE_REQUESTED_ACTION_OPTIONS,
  CHALLENGE_STATUS_OPTIONS,
} from "../challenge/contracts.js";
import { authenticateRequest } from "../auth/auth.js";
import { realtimeEventBus } from "../realtime/event-bus.js";
import type { TraceService } from "../trace/service.js";
import { canSeeRecord, roleCheck } from "../auth/permissions.js";

const CreateChallengeBody = z.object({
  traceId: z.string().uuid(),
  reason: z.enum(CHALLENGE_REASON_OPTIONS),
  requestedAction: z.enum(CHALLENGE_REQUESTED_ACTION_OPTIONS),
  details: z.string().min(3).max(1000).optional(),
});

const UpdateChallengeStatusBody = z.object({
  status: z.enum(CHALLENGE_STATUS_OPTIONS),
  // Spaces at either end are dropped first, so a note of only spaces is refused (400), like
  // a note under 3 characters. A note cannot be cleared through this route: leave it out to
  // keep the one already written (challenge/service.ts), or give a new one to replace it.
  reviewerNote: z.string().trim().min(3).max(1000).optional(),
});

/** "aa5a528b-7fcb-..." -> "AA5A528B": the first 8 characters, upper case. */
export function challengeReference(challengeId: string): string {
  return challengeId.replaceAll("-", "").slice(0, 8).toUpperCase();
}

export function registerChallengeRoutes(
  app: FastifyInstance,
  challengeService: ChallengeService,
  traceService: TraceService,
  reviewOutbox: ReviewOutbox | null = null,
): void {
  app.post("/v1/challenges", { preHandler: authenticateRequest }, async (request, reply) => {
    const parsed = CreateChallengeBody.safeParse(request.body);
    if (parsed.success === false) {
      return reply.status(400).send({ error: "invalid request", issues: parsed.error.issues });
    }

    const traceBelongsToCustomer = await traceService.belongsToCustomer(
      parsed.data.traceId,
      request.user.customerId,
    );
    if (traceBelongsToCustomer === false) {
      return reply.status(404).send({ error: "trace not found for customer scope" });
    }

    const created = await challengeService.create({
      customerId: request.user.customerId,
      traceId: parsed.data.traceId,
      reason: parsed.data.reason,
      requestedAction: parsed.data.requestedAction,
      details: parsed.data.details,
    });

    realtimeEventBus.publish({
      type: "challenge_requested",
      customerId: request.user.customerId,
      traceId: parsed.data.traceId,
      timestamp: new Date().toISOString(),
      message: `Challenge logged: ${created.record.challengeId}`,
    });

    /**
     * A new request goes to the Langfuse "Human review requests" queue through
     * the outbox: saved first, delivered after, retried if Langfuse is down.
     * A repeat of the same request is not queued twice.
     */
    const review =
      created.created && reviewOutbox
        ? await reviewOutbox.submit("review", created.record.traceId)
        : null;

    return reply.status(created.created ? 201 : 200).send({
      challengeId: created.record.challengeId,
      /** What the customer quotes if they get in touch: short, readable, never the raw ids. */
      reference: challengeReference(created.record.challengeId),
      status: created.record.status,
      traceId: created.record.traceId,
      created: created.created,
      review,
      nextStep: "A person will check this answer and reply through the usual support channels.",
    });
  });

  app.get("/v1/challenges", { preHandler: authenticateRequest }, async (request) => {
    const records = await challengeService.listForUser({
      customerId: request.user.customerId,
      role: request.user.role,
    });
    return { items: records };
  });

  app.get(
    "/v1/challenges/:challengeId",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      const params = z.object({ challengeId: z.string().uuid() }).safeParse(request.params);
      if (params.success === false) {
        return reply.status(400).send({ error: "invalid challenge id" });
      }

      const record = await challengeService.get(params.data.challengeId);
      // Another customer's challenge answers exactly like a missing one (404,
      // "not found"), never 403 ("forbidden"), so a caller cannot tell that
      // a record with that id exists (doc 24, G7). A reviewer still sees
      // every customer's (canSeeRecord).
      if (record === null || !canSeeRecord(request.user, record.customerId)) {
        return reply.status(404).send({ error: "challenge not found" });
      }

      return reply.send(record);
    },
  );

  app.patch(
    "/v1/challenges/:challengeId/status",
    { preHandler: [authenticateRequest, roleCheck("challenge.setStatus")] },
    async (request, reply) => {
      const params = z.object({ challengeId: z.string().uuid() }).safeParse(request.params);
      const parsed = UpdateChallengeStatusBody.safeParse(request.body);
      if (params.success === false || parsed.success === false) {
        return reply.status(400).send({ error: "invalid request" });
      }

      const updated = await challengeService.updateStatus({
        challengeId: params.data.challengeId,
        status: parsed.data.status,
        reviewedBy: request.user.customerId,
        reviewerNote: parsed.data.reviewerNote,
      });

      if (updated === null) {
        return reply.status(404).send({ error: "challenge not found" });
      }

      return reply.send(updated);
    },
  );
}
