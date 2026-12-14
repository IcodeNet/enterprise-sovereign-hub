import type { FastifyInstance, RouteOptions } from "fastify";
import { isRoleCheck } from "./permissions.js";
import { isPersonSignInCheck } from "./sign-in-check.js";

/**
 * Who may use a route once signed in (E04, policy engine, issue #5, gap G2 in
 * docs/industrialisation/14-e04-policy-inventory.md).
 *
 * A route a person signs in to must make a role decision. Either it names a
 * role-limited action (roleCheck in permissions.ts, after its sign-in check),
 * or it is listed below with the reason any signed-in person, customer or
 * reviewer, may use it. Otherwise the server refuses to start
 * (guardRouteRoles), so a forgotten role check is caught at start-up, not
 * only by the role matrix test before merge.
 *
 * Being listed here says nothing about whose records a route shows: where a
 * route holds a person's records, its handler still shows a customer only
 * their own and a reviewer everyone's (canSeeRecord and listScope).
 *
 * `developer tool` routes exist only while developer tools are switched on
 * (shared/dev-tools.ts); they are listed so the guard knows they were
 * decided, not because every deployment serves them.
 *
 * Adding a route here is a security decision: say why in its reason.
 */
export type AnySignedInKind = "signed-in" | "developer tool";

export interface AnySignedInRoute {
  kind: AnySignedInKind;
  reason: string;
}

const DEVELOPER_TOOL: AnySignedInRoute = {
  kind: "developer tool",
  reason:
    "a developer view for building and testing the assistant; served only while developer tools are on (off in production by default)",
};

export const ANY_SIGNED_IN_ROUTES: Readonly<Record<string, AnySignedInRoute>> = Object.freeze({
  "POST /v1/chat": {
    kind: "signed-in",
    reason:
      "one chat turn for the signed-in person; what the turn may do is decided by the intent and tool rules, not by role",
  },
  "POST /v1/challenges": {
    kind: "signed-in",
    reason: "disputes a reply; stored under the signed-in person's own id",
  },
  "GET /v1/challenges": {
    kind: "signed-in",
    reason: "lists challenges: a customer's own, or everyone's for a reviewer (listScope)",
  },
  "GET /v1/challenges/:challengeId": {
    kind: "signed-in",
    reason: "one challenge, shown only to its customer or a reviewer (canSeeRecord)",
  },
  "POST /v1/approvals/request": {
    kind: "signed-in",
    reason:
      "asks for a reviewer's sign-off on the signed-in person's own behalf; deciding it is reviewer only",
  },
  "GET /v1/approvals/:approvalId": {
    kind: "signed-in",
    reason: "one approval, shown only to its customer or a reviewer (canSeeRecord)",
  },
  "GET /v1/writes/:writeId": {
    kind: "signed-in",
    reason: "a confirmation card, found only under the signed-in person's own id",
  },
  "GET /v1/traces/:traceId": {
    kind: "signed-in",
    reason: "the record of one turn, shown only to its customer or a reviewer (canSeeRecord)",
  },
  "GET /v1/realtime/stream": {
    kind: "signed-in",
    reason: "live events for the signed-in person's own id only",
  },
  "POST /v1/feedback": {
    kind: "signed-in",
    reason: "a rating of one of the signed-in person's own turns",
  },
  "GET /v1/goal": {
    kind: "signed-in",
    reason: "the signed-in person's own savings goal",
  },
  "PUT /v1/goal": {
    kind: "signed-in",
    reason: "sets the signed-in person's own savings goal",
  },
  "DELETE /v1/goal": {
    kind: "signed-in",
    reason: "withdraws the signed-in person's own savings goal",
  },
  "GET /v1/profiles": {
    kind: "signed-in",
    reason:
      "the people the page can show: only the signed-in person's own row while developer tools are off",
  },
  "GET /v1/models": DEVELOPER_TOOL,
  "GET /v1/dev/questions": DEVELOPER_TOOL,
  "GET /v1/dev/customer-record": DEVELOPER_TOOL,
  "GET /v1/dev/readiness": DEVELOPER_TOOL,
  "GET /v1/dev/rows": DEVELOPER_TOOL,
  "POST /v1/dev/rows": DEVELOPER_TOOL,
  "POST /v1/dev/rows/activate": DEVELOPER_TOOL,
  "POST /v1/dev/labels": DEVELOPER_TOOL,
  "GET /v1/dev/installation": DEVELOPER_TOOL,
  "GET /v1/dev/scored-sets": DEVELOPER_TOOL,
  "GET /v1/dev/experiments": DEVELOPER_TOOL,
  "POST /v1/dev/experiments": DEVELOPER_TOOL,
  "GET /v1/dev/experiments/:id": DEVELOPER_TOOL,
  "POST /v1/dev/experiments/:id/runs": DEVELOPER_TOOL,
  "POST /v1/dev/experiments/:id/runs/:runId/sets": DEVELOPER_TOOL,
  "GET /v1/dev/experiments/:id/runs/:runId/progress": DEVELOPER_TOOL,
  "POST /v1/dev/experiments/:id/runs/:runId/turns": DEVELOPER_TOOL,
  "GET /v1/dev/error-analysis": DEVELOPER_TOOL,
  "POST /v1/dev/failure-kinds": DEVELOPER_TOOL,
  "POST /v1/dev/failure-kinds/assign": DEVELOPER_TOOL,
});

function stepsOf(preHandler: RouteOptions["preHandler"]): unknown[] {
  if (preHandler === undefined || preHandler === null) return [];
  return Array.isArray(preHandler) ? preHandler : [preHandler];
}

/**
 * Fastify's own OPTIONS route on "*" (browsers' CORS checks) has no sign-in
 * check, so it never reaches the role rule. A HEAD route beside a GET carries
 * the GET's options, role check included; when the GET is listed as open to
 * any signed-in person, so is its HEAD.
 */
function listedAsAnySignedIn(
  method: string,
  url: string,
  table: Readonly<Record<string, AnySignedInRoute>>,
): boolean {
  if (Object.hasOwn(table, `${method} ${url}`)) return true;
  return method === "HEAD" && Object.hasOwn(table, `GET ${url}`);
}

/**
 * Makes the server refuse to start if a route a person signs in to makes no
 * role decision (E04, gap G2). Call it right after creating the app, beside
 * guardRouteSignIn (open-routes.ts): Fastify's `onRoute` hook then sees every
 * route, including routes that plugins register later.
 *
 * A route counts as one a person signs in to when one of its preHandlers is a
 * person's sign-in check (the bearer-token check; platform-key routes are
 * for other systems and have no role). It then needs one of:
 * - a role check (roleCheck in permissions.ts) after the sign-in check, or
 * - an entry in ANY_SIGNED_IN_ROUTES with the reason any signed-in person
 *   may use it, and no role check (a route cannot be both).
 *
 * This only decides whether the server starts. It changes no answer a
 * running route gives.
 */
export function guardRouteRoles(
  app: FastifyInstance,
  table: Readonly<Record<string, AnySignedInRoute>> = ANY_SIGNED_IN_ROUTES,
): void {
  app.addHook("onRoute", (route) => {
    const steps = stepsOf(route.preHandler);
    const signIn = steps.findIndex(isPersonSignInCheck);
    if (signIn === -1) return;
    const role = steps.findIndex(isRoleCheck);
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      const key = `${method} ${route.url}`;
      const listed = listedAsAnySignedIn(method, route.url, table);
      if (role !== -1 && role < signIn) {
        throw new Error(
          `${key} checks the role before the sign-in check: put roleCheck after authenticateRequest in its preHandler list`,
        );
      }
      if (role !== -1 && listed) {
        throw new Error(
          `${key} has a role check but is also listed in ANY_SIGNED_IN_ROUTES (apps/api/src/auth/role-routes.ts): remove one, so the two cannot disagree`,
        );
      }
      if (role !== -1 || listed) continue;
      throw new Error(
        `${key} lets anyone signed in through without a role check: add roleCheck("<action>") from apps/api/src/auth/permissions.ts after its sign-in check, or list it in ANY_SIGNED_IN_ROUTES (apps/api/src/auth/role-routes.ts) with the reason any signed-in person may use it`,
      );
    }
  });
}
