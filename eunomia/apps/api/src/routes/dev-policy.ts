/**
 * The Policy Studio, read only (E04, issue #5; doc 14, section 5, item 5):
 * today's rules as JSON, for the developer view that shows them.
 *
 * Every value here is read from the code's own tables at the moment of the
 * request, never copied: the intent decisions from evaluateIntentPolicy, the
 * tool registry, the role table, the installation's domain pack, the card
 * time limits, the platform-key scopes and limit, and the developer-tools
 * switch, with a short fingerprint of each rule set (doc 14, item 2). Change a
 * table and this answer changes with it. The answer is built in
 * policy/policy-studio-view.ts; this file is the route.
 *
 * It decides nothing and changes nothing: no editing, no suggestions, no
 * scoring. Reviewers only (`policy.view`). Since 23 December 2026 (E09,
 * doc 23, section 3, item 9: the standalone staff page `/admin`) the route
 * is served whether developer tools are on or off, so production's staff
 * page can read it; the role check is unchanged, so a customer still gets
 * 403 and a signed-out caller 401.
 *
 * The id numbers R1 to R9 are the rule sets of
 * docs/industrialisation/14-e04-policy-inventory.md, section 1.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import { roleCheck } from "../auth/permissions.js";
import { platformKeyScopeOf } from "../platform/authenticate.js";
import type { KeyScope } from "../platform/keys.js";
import { policyStudioView, type DevPolicyDeps } from "../policy/policy-studio-view.js";

// The answer itself lives in policy/policy-studio-view.ts; re-exported for the route's callers.
export {
  POLICY_STUDIO_ROUTE,
  policyStudioView,
  type DevPolicyDeps,
  type IntentDecisionRow,
  type PolicyStudioView,
} from "../policy/policy-studio-view.js";

/**
 * Records each route whose preHandler is a platform-key check, with the scope
 * it asks for. Call before the public API is registered (buildApp does it
 * beside the start-up guards).
 */
export function collectPlatformKeyRoutes(
  app: FastifyInstance,
): ReadonlyArray<{ route: string; scope: KeyScope }> {
  const routes: Array<{ route: string; scope: KeyScope }> = [];
  app.addHook("onRoute", (route) => {
    const steps = route.preHandler
      ? Array.isArray(route.preHandler)
        ? route.preHandler
        : [route.preHandler]
      : [];
    const scope = steps.map(platformKeyScopeOf).find((found) => found !== undefined);
    if (scope === undefined) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    // Fastify's own HEAD beside a GET mirrors it; it is not a route of its own.
    for (const method of methods.filter((name) => name !== "HEAD")) {
      routes.push({ route: `${method} ${route.url}`, scope });
    }
  });
  return routes;
}

/**
 * Registers GET /v1/dev/policy for the staff page (`/admin`), with developer
 * tools on or off. `devTools` is only what the answer reports for R9 (the
 * developer-tools switch). A signed-in customer is refused 403 by the role
 * check (`policy.view`), before the answer is built.
 */
export function registerDevPolicyRoutes(
  app: FastifyInstance,
  devTools: boolean,
  deps: DevPolicyDeps = {},
): void {
  app.get(
    "/v1/dev/policy",
    { preHandler: [authenticateRequest, roleCheck("policy.view")] },
    async () => policyStudioView(deps, devTools),
  );
}
