/**
 * The reviewer queue, read only (E09, issue #10; doc 23, section 3, item 5):
 * GET /v1/dev/review-queue, the approvals waiting for a reviewer's decision
 * and the challenges not yet closed. The answer is built in
 * admin/review-queue-view.ts from an explicit list of fields.
 *
 * Reviewers only, through the existing action `approval.decide` (the same
 * check as deciding an approval; `challenge.setStatus` names the same role),
 * so no role rule changed. Since 24 December 2026 (the owner's decision) the
 * route is served with developer tools on or off, for the staff page `/admin`
 * (doc 23, section 3, items 5 and 9), like the other staff panels' routes
 * (routes/dev-partners.ts); the role check is unchanged.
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
  APPROVAL_DECISION_ROUTE,
  CHALLENGE_STATUS_ROUTE,
  REVIEW_QUEUE_ROUTE,
  reviewQueueView,
  type ReviewQueueSources,
  type ReviewQueueView,
} from "../admin/review-queue-view.js";

/**
 * Registers GET /v1/dev/review-queue, with developer tools on or off. A
 * signed-in customer is refused 403 by the role check, before anything is
 * read, so a customer's reply holds the refusal and nothing else.
 */
export function registerDevReviewQueueRoutes(
  app: FastifyInstance,
  sources: ReviewQueueSources,
): void {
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
