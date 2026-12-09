import type { FastifyReply, FastifyRequest } from "fastify";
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
 * sure of that); these rules apply to whoever signed in.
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
  /** Confirm a change to the customer's own account, such as giving notice. */
  "write.confirm": {
    role: "customer",
    refusal: "only the customer can confirm their own request",
  },
} as const satisfies Record<string, { role: AuthenticatedUser["role"]; refusal: string }>;

export type RoleLimitedAction = keyof typeof ACTION_ROLES;

/** True when the signed-in user's role may perform the action. */
export function mayPerform(user: AuthenticatedUser, action: RoleLimitedAction): boolean {
  return user.role === ACTION_ROLES[action].role;
}

/**
 * For a route handler: refuses with 403 and returns false when the signed-in
 * user's role may not perform the action; returns true to carry on.
 */
export function allowedOrRefused(
  request: FastifyRequest,
  reply: FastifyReply,
  action: RoleLimitedAction,
): boolean {
  if (mayPerform(request.user, action)) return true;
  void reply.status(403).send({ error: ACTION_ROLES[action].refusal });
  return false;
}

/** A customer sees only their own records; a reviewer sees everyone's. */
export function canSeeRecord(user: AuthenticatedUser, ownerCustomerId: string): boolean {
  return user.role === "reviewer" || ownerCustomerId === user.customerId;
}

/** Whose records a list shows: one customer's, or everyone's (null) for a reviewer. */
export function listScope(user: Pick<AuthenticatedUser, "role" | "customerId">): string | null {
  return user.role === "reviewer" ? null : user.customerId;
}
