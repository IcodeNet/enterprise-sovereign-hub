/**
 * The partner and key list, read only (E09, issue #10; doc 23, section 3,
 * item 4): GET /v1/dev/partners, every partner of the public API with its
 * platform keys (name, scope, status and times; never the secret or its
 * hash) and the customers it may act for. The answer is built in
 * admin/partners-view.ts from an explicit list of fields.
 *
 * Reviewers only, through the Policy Studio's own action `policy.view` (a
 * separate permission would be an owner decision, doc 23). Since 23 December
 * 2026 the route is served with developer tools on or off, for the staff page
 * `/admin` (doc 23, section 3, item 9), as the Settings panel
 * (routes/dev-settings.ts); the role check is unchanged.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import { roleCheck } from "../auth/permissions.js";
import { partnersView, type PartnersSources } from "../admin/partners-view.js";

export {
  CUSTOMERS_SHOWN_PER_PARTNER,
  KEY_FIELDS,
  PARTNERS_PANEL_ROUTE,
  partnersView,
  type PartnersSources,
  type PartnersView,
} from "../admin/partners-view.js";

/**
 * Registers GET /v1/dev/partners, with developer tools on or off. `sources`
 * is null when this server has no public API (no database): the answer then
 * says so and lists no partner. A signed-in customer is refused 403 by the
 * role check, before anything is read, so a customer's reply holds the
 * refusal and nothing else.
 */
export function registerDevPartnersRoutes(
  app: FastifyInstance,
  sources: PartnersSources | null,
): void {
  app.get(
    "/v1/dev/partners",
    // Reuses the Policy Studio's reviewer-only `policy.view` on purpose: a permission of
    // its own would change the role rules (R3 in doc 14), which is an owner decision.
    { preHandler: [authenticateRequest, roleCheck("policy.view")] },
    async (request, reply) => {
      try {
        return await partnersView(sources);
      } catch (error: unknown) {
        // The error is logged for the operator; the answer never carries its text,
        // because a database error can name its host.
        request.log.warn({ err: error }, "partner list: could not read the keys or grants");
        return reply.status(503).send({ error: "the partner list could not be read" });
      }
    },
  );
}
