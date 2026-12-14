import type { FastifyInstance, RouteOptions } from "fastify";
import { isRoleCheck } from "./permissions.js";
import { isPersonSignInCheck, isPlatformKeyCheck } from "./sign-in-check.js";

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
 * A few `signed-in` routes are also served only while developer tools are on
 * (server.ts registers them inside its developer-tools branch); they carry
 * `devToolsOnly: true` so the Policy Studio (R9) counts them with the
 * developer routes. route-role-matrix.test.ts checks they answer 404 when off.
 *
 * Adding a route here is a security decision: say why in its reason.
 */
export type AnySignedInKind = "signed-in" | "developer tool";

export interface AnySignedInRoute {
  kind: AnySignedInKind;
  reason: string;
  /** True when server.ts registers the route only while developer tools are on. */
  devToolsOnly?: true;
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
    devToolsOnly: true,
    reason: "the record of one turn, shown only to its customer or a reviewer (canSeeRecord)",
  },
  "GET /v1/realtime/stream": {
    kind: "signed-in",
    devToolsOnly: true,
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

/** Where the public API for partner systems lives (routes/public-api.ts). */
export const PUBLIC_API_PREFIX = "/public/v1";

/** True for a path of the public API: /public/v1 itself or a path under it. */
function isPublicApiPath(url: string): boolean {
  return url === PUBLIC_API_PREFIX || url.startsWith(`${PUBLIC_API_PREFIX}/`);
}

/** True when the route declares a constraint (a host, a version, ...) on top of its path. */
function hasConstraints(constraints: RouteOptions["constraints"]): boolean {
  return constraints !== undefined && constraints !== null && Object.keys(constraints).length > 0;
}

/**
 * Makes the server refuse to start if a route a person signs in to makes no
 * role decision (E04, gap G2). Call it right after creating the app, beside
 * guardRouteSignIn (open-routes.ts): Fastify's `onRoute` hook then sees every
 * route, including routes that plugins register later.
 *
 * A route counts as one a person signs in to when one of its preHandlers is a
 * person's sign-in check (the bearer-token check). It then needs one of:
 * - a role check (roleCheck in permissions.ts) after the sign-in check, or
 * - an entry in ANY_SIGNED_IN_ROUTES with the reason any signed-in person
 *   may use it, and no role check (a route cannot be both).
 *
 * Since issue #93 the guard also refuses:
 * - a platform-key check (markPlatformKeyCheck) on a path outside
 *   /public/v1: platform keys are for the public API only, so the mark is
 *   no way round the role rule;
 * - a listed route that declares a constraint (`constraints`, such as a
 *   host): the table names a method and a path only, so it cannot say which
 *   host it meant. Give such a route a role check instead;
 * - a HEAD route written by hand on a listed GET path. Only the HEAD route
 *   Fastify adds itself beside a GET (registered straight after it, with the
 *   same handler and the same preHandler list) shares the GET's entry; a HEAD
 *   written by hand needs its own "HEAD <path>" entry or a role check.
 *
 * This only decides whether the server starts. It changes no answer a
 * running route gives.
 */
export function guardRouteRoles(
  app: FastifyInstance,
  table: Readonly<Record<string, AnySignedInRoute>> = ANY_SIGNED_IN_ROUTES,
): void {
  // The GET route seen last, so the HEAD route Fastify adds beside it (it is
  // registered at once and carries the GET's very own handler and preHandler
  // list) can be told apart from a HEAD route written by hand.
  let previousGet: { url: string; handler: unknown; preHandler: unknown } | undefined;
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const automaticHead =
      methods.length === 1 &&
      methods[0] === "HEAD" &&
      previousGet !== undefined &&
      previousGet.url === route.url &&
      previousGet.handler === route.handler &&
      previousGet.preHandler === route.preHandler;
    previousGet =
      methods.includes("GET") && !methods.includes("HEAD")
        ? { url: route.url, handler: route.handler, preHandler: route.preHandler }
        : undefined;

    const steps = stepsOf(route.preHandler);
    if (steps.some(isPlatformKeyCheck) && !isPublicApiPath(route.url)) {
      throw new Error(
        `${methods.join(",")} ${route.url} uses a platform-key check outside ${PUBLIC_API_PREFIX}: platform keys are for the public API only, so sign a person in with authenticateRequest (and add a role decision), or move the route under ${PUBLIC_API_PREFIX}`,
      );
    }
    const signIn = steps.findIndex(isPersonSignInCheck);
    if (signIn === -1) return;
    const role = steps.findIndex(isRoleCheck);
    for (const method of methods) {
      const key = `${method} ${route.url}`;
      const listed =
        Object.hasOwn(table, key) ||
        (automaticHead && method === "HEAD" && Object.hasOwn(table, `GET ${route.url}`));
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
      if (role === -1 && listed && hasConstraints(route.constraints)) {
        throw new Error(
          `${key} is listed in ANY_SIGNED_IN_ROUTES but also declares a constraint (${Object.keys(route.constraints ?? {}).join(", ")}); the list names a method and a path only, so give this route a role check instead`,
        );
      }
      if (role !== -1 || listed) continue;
      throw new Error(
        `${key} lets anyone signed in through without a role check: add roleCheck("<action>") from apps/api/src/auth/permissions.ts after its sign-in check, or list it in ANY_SIGNED_IN_ROUTES (apps/api/src/auth/role-routes.ts) with the reason any signed-in person may use it`,
      );
    }
  });
}
