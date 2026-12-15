import type { FastifyInstance, RouteOptions } from "fastify";
import { isSignInCheck } from "./sign-in-check.js";

/**
 * Routes that answer without a bearer token or platform key, and why.
 * Every other route must check who is calling. Adding a route here is a
 * security decision: say why in its reason.
 */
export const OPEN_ROUTES: Readonly<Record<string, string>> = {
  "GET /health":
    "the container platform asks it whether the process is up (a liveness probe); answers only that",
  "GET /ready":
    "the container platform asks it whether the server can take traffic (a readiness probe); no customer data",
  "GET /v1/installation": "branding and settings the web app shows before sign-in",
  "POST /v1/alerts/langfuse":
    "webhook from Langfuse (the tracing service); checks its HMAC signature (a code made from the message and a shared secret) in the handler",
  "POST /v1/inbound/:channel":
    "messages from a chat channel; checks channel id, signature and timestamp in the handler",
};

/** True when one of the route's preHandlers is a marked sign-in check (sign-in-check.ts). */
function hasSignInCheck(preHandler: RouteOptions["preHandler"]): boolean {
  if (preHandler === undefined || preHandler === null) return false;
  const steps: unknown[] = Array.isArray(preHandler) ? preHandler : [preHandler];
  return steps.some(isSignInCheck);
}

/**
 * The routes Fastify adds on its own: OPTIONS on the catch-all path "*"
 * (browsers' CORS checks), and HEAD beside a GET. A HEAD route carries its
 * GET's options, sign-in check included, so it needs listing only when its
 * GET is an open route.
 */
function isAutomatic(method: string, url: string): boolean {
  if (method === "OPTIONS" && url === "*") return true;
  return method === "HEAD" && `GET ${url}` in OPEN_ROUTES;
}

/**
 * Makes the server refuse to start if any route has no sign-in check and is
 * not in OPEN_ROUTES (E02, enterprise authentication, issue #3). Each route
 * opts into authentication through Fastify's `preHandler` option (a function
 * that runs before the route's handler), so without this a route written
 * without one would be open to anyone. Call it right after creating the app:
 * Fastify's `onRoute` hook then sees every route, including routes that
 * plugins register later.
 *
 * Only a preHandler marked with markSignInCheck counts (the bearer-token
 * check and the platform-key check carry the mark), so a route whose only
 * step is, for example, an idempotency check is refused. The route inventory
 * test (route-auth-inventory.test.ts) also proves each route really answers
 * 401 without credentials.
 */
export function guardRouteSignIn(app: FastifyInstance): void {
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      if (isAutomatic(method, route.url)) continue;
      const key = `${method} ${route.url}`;
      if (key in OPEN_ROUTES) continue;
      if (hasSignInCheck(route.preHandler)) continue;
      throw new Error(
        `${key} has no sign-in check: add a sign-in check (authenticateRequest for bearer tokens, or platformAuthenticator for platform keys) as a preHandler, or list it in OPEN_ROUTES (apps/api/src/auth/open-routes.ts) with the reason it is open`,
      );
    }
  });
}
