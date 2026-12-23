/**
 * The reviewer queue, read only (E09, issue #10; doc 23, section 3, item 5):
 * GET /v1/dev/review-queue, the approvals waiting for a reviewer's decision
 * and the challenges not yet closed. The answer is built in
 * admin/review-queue-view.ts from an explicit list of fields.
 *
 * Reviewers only, through the existing action `approval.decide` (the same
 * check as deciding an approval; `challenge.setStatus` names the same role),
 * so no role rule changed. The route exists only while developer tools are
 * on, like the other staff panels' routes (routes/dev-partners.ts); switched
 * off it is not registered, so everyone gets 404.
 *
 * Deciding is not here: the panel uses the existing
 * POST /v1/approvals/:approvalId/decision and
 * PATCH /v1/challenges/:challengeId/status, with their own role checks.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import { roleCheck } from "../auth/permissions.js";
import { reviewQueueView, type ReviewQueueSources } from "../admin/review-queue-view.js";

export {
  APPROVAL_FIELDS,
  CHALLENGE_FIELDS,
  QUEUE_LIMIT,
  REQUEST_TEXT_LIMIT,
  REVIEW_QUEUE_ROUTE,
  reviewQueueView,
  type ReviewQueueSources,
  type ReviewQueueView,
} from "../admin/review-queue-view.js";

/**
 * Registers GET /v1/dev/review-queue only while developer tools are on. A
 * signed-in customer is refused 403 by the role check, before anything is
 * read, so a customer's reply holds the refusal and nothing else.
 */
export function registerDevReviewQueueRoutes(
  app: FastifyInstance,
  enabled: boolean,
  sources: ReviewQueueSources,
): void {
  if (!enabled) return;
  app.get(
    "/v1/dev/review-queue",
    { preHandler: [authenticateRequest, roleCheck("approval.decide")] },
    async (request, reply) => {
      try {
        return await reviewQueueView(sources);
      } catch (error: unknown) {
        // Logged for the operator; the answer never carries the error's text,
        // because a database error can name its host.
        request.log.warn({ err: error }, "review queue: could not read approvals or challenges");
        return reply.status(503).send({ error: "the review queue could not be read" });
      }
    },
  );
}
