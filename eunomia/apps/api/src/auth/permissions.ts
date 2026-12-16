import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { AuthenticatedUser } from "./identity.js";

/**
 * Who may do what, in one place (E02, enterprise authentication and
 * authorisation, issue #3). Before this, each route handler wrote its own
 * role check; now the handlers name an action and this file decides.
 *
 * Two kinds of rule:
 * - **actions limited to one role**, in ACTION_ROLES below. A caller with
 *   another role is refused with 403 (forbidden) and the reason in plain words;
 * - **seeing a record**: a customer sees only their own records; a reviewer
 *   sees everyone's, because reviewing them is their job (canSeeRecord).
 *
 * Every route still needs a sign-in check first (auth/open-routes.ts makes
 * sure of that); these rules apply to whoever signed in. A route that admits
 * any signed-in person without naming an action here must be listed, with
 * its reason, in ANY_SIGNED_IN_ROUTES (auth/role-routes.ts), or the server
 * will not start (E04, issue #5, gap G2).
 */
export const ACTION_ROLES = {
  /** Approve or reject a request that needs a reviewer's sign-off. */
  "approval.decide": {
    role: "reviewer",
    refusal: "reviewer role required",
  },
  /** Move a customer's challenge (a dispute of a reply) to a new status. */
  "challenge.setStatus": {
    role: "reviewer",
    refusal: "reviewer role required",
  },
  /**
   * Read today's rules in the Policy Studio (E04, issue #5): a developer view,
   * read only. Reviewers only, because it lists how every decision is made.
   */
  "policy.view": {
    role: "reviewer",
    refusal: "reviewer role required",
  },
  /**
   * Read the settings in force in the Settings panel (E09, issue #10; doc 23,
   * section 3, item 3): a developer view, read only, values never secrets.
   * Reviewers only, because it shows how the deployment is set up.
   */
  "settings.view": {
    role: "reviewer",
    refusal: "reviewer role required",
  },
  /** Confirm a change to the customer's own account, such as giving notice. */
  "write.confirm": {
    role: "customer",
    refusal: "only the customer can confirm their own request",
  },
} as const satisfies Record<string, { role: AuthenticatedUser["role"]; refusal: string }>;

export type RoleLimitedAction = keyof typeof ACTION_ROLES;

/** The refusal for an action name ACTION_ROLES does not list (deny by default). */
export const UNKNOWN_ACTION_REFUSAL = "no role may perform this action";

/**
 * The rule for an action, or undefined when ACTION_ROLES does not list it.
 * The compiler stops typed code naming an unlisted action; a cast or plain
 * JavaScript can still pass one, and Object.hasOwn keeps names such as
 * "toString" (inherited by every object, not listed here) from matching.
 */
function ruleFor(action: string): (typeof ACTION_ROLES)[RoleLimitedAction] | undefined {
  return Object.hasOwn(ACTION_ROLES, action)
    ? ACTION_ROLES[action as RoleLimitedAction]
    : undefined;
}

/**
 * True when the signed-in user's role may perform the action. An action no
 * rule covers is refused (false), never allowed and never an error (E04,
 * gap G2: it used to throw a TypeError, so a 500).
 */
export function mayPerform(user: AuthenticatedUser, action: RoleLimitedAction): boolean {
  const rule = ruleFor(action);
  return rule !== undefined && user.role === rule.role;
}

/**
 * For a route handler: refuses with 403 and returns false when the signed-in
 * user's role may not perform the action; returns true to carry on. The
 * answer's shape is the same for every refusal: `{ error: <plain words> }`.
 */
export function allowedOrRefused(
  request: FastifyRequest,
  reply: FastifyReply,
  action: RoleLimitedAction,
): boolean {
  if (request.user !== undefined && mayPerform(request.user, action)) return true;
  void reply.status(403).send({ error: ruleFor(action)?.refusal ?? UNKNOWN_ACTION_REFUSAL });
  return false;
}

/** The role checks made by roleCheck, so the start-up guard can recognise them. */
const roleChecks = new WeakSet<object>();

/**
 * A route step (Fastify `preHandler`) that lets the request through only when
 * the signed-in user's role may perform the action, and otherwise answers 403
 * with the action's refusal, exactly as allowedOrRefused does. Put it after
 * the sign-in check: `preHandler: [authenticateRequest, roleCheck("approval.decide")]`.
 *
 * Naming the check on the route, rather than calling it inside the handler,
 * lets the start-up guard (guardRouteRoles, auth/role-routes.ts) see that the
 * route has one. Only functions made here carry the mark; a wrapped copy
 * does not, and the guard then refuses the route, the safe way to fail.
 *
 * Routes are declared while the server starts, so an action ACTION_ROLES does
 * not list (passed by a cast or plain JavaScript) stops the start here with a
 * plain message, instead of starting a route that answers 403 to everyone
 * with nothing in the log but "request completed 403" (issue #93).
 */
export function roleCheck(action: RoleLimitedAction): preHandlerAsyncHookHandler {
  if (ruleFor(action) === undefined) {
    throw new Error(
      `roleCheck(${JSON.stringify(action)}) names an action no role rule covers: add it to ACTION_ROLES in apps/api/src/auth/permissions.ts with its role and refusal, or name an action listed there`,
    );
  }
  const check: preHandlerAsyncHookHandler = async (request, reply) => {
    allowedOrRefused(request, reply, action);
  };
  roleChecks.add(check);
  return check;
}

/** True when the value is a route step made by roleCheck. */
export function isRoleCheck(value: unknown): boolean {
  return typeof value === "function" && roleChecks.has(value);
}

/** A customer sees only their own records; a reviewer sees everyone's. */
export function canSeeRecord(user: AuthenticatedUser, ownerCustomerId: string): boolean {
  return user.role === "reviewer" || ownerCustomerId === user.customerId;
}

/** Whose records a list shows: one customer's, or everyone's (null) for a reviewer. */
export function listScope(user: Pick<AuthenticatedUser, "role" | "customerId">): string | null {
  return user.role === "reviewer" ? null : user.customerId;
}
