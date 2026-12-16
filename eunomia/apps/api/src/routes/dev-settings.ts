/**
 * The Settings panel, read only (E09, issue #10; doc 23, section 3, item 3):
 * GET /v1/dev/settings, the settings in force that an administrator needs to
 * know about, as values only and never a secret. The answer is built in
 * admin/settings-view.ts from an explicit list of fields.
 *
 * Reviewers only, through the Policy Studio's own action `policy.view` (a
 * separate permission would be an owner decision, doc 23), and the route exists only while developer
 * tools are on; switched off it is not registered, so everyone gets 404, as
 * with the Policy Studio (routes/dev-policy.ts).
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import { roleCheck } from "../auth/permissions.js";
import { settingsView, type SettingsSources } from "../admin/settings-view.js";

export {
  SETTINGS_FIELDS,
  SETTINGS_PANEL_ROUTE,
  settingsView,
  type SettingsSources,
  type SettingsView,
} from "../admin/settings-view.js";

/**
 * Registers GET /v1/dev/settings only while developer tools are on. A
 * signed-in customer is refused 403 by the role check, before the answer is
 * built, so a customer's reply holds the refusal and nothing else.
 */
export function registerDevSettingsRoutes(
  app: FastifyInstance,
  enabled: boolean,
  sources: SettingsSources,
): void {
  if (!enabled) return;
  app.get(
    "/v1/dev/settings",
    // Reuses the Policy Studio's reviewer-only `policy.view` on purpose: a permission of
    // its own would change the role rules (R3 in doc 14), which is an owner decision.
    { preHandler: [authenticateRequest, roleCheck("policy.view")] },
    async () => settingsView(sources),
  );
}
