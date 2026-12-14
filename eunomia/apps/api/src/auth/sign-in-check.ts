/**
 * A mark for the functions that really check who is calling (a bearer token
 * or a platform key). The start-up guard in open-routes.ts accepts a route
 * only if one of its preHandlers carries this mark, so a route whose only
 * step does something else (an idempotency check, a rate limit) can't pass
 * as signed in (E02, enterprise authentication, issue #3).
 *
 * The mark is membership of a set private to this module, so nothing outside
 * it can add a function without calling markSignInCheck. A wrapped or bound
 * copy of a marked function is not marked: the guard then refuses the route,
 * which is the safe way to fail.
 */
const signInChecks = new WeakSet<object>();

/** Marks a sign-in check and returns the same function. */
export function markSignInCheck<T extends (...args: never[]) => unknown>(check: T): T {
  signInChecks.add(check);
  return check;
}

/** True when the value is a function marked with markSignInCheck. */
export function isSignInCheck(value: unknown): boolean {
  return typeof value === "function" && signInChecks.has(value);
}

/**
 * Platform-key checks (platform/authenticate.ts) are sign-in checks too, but
 * the caller is another system, not a signed-in person with a role. Marking
 * them apart lets the role guard (auth/role-routes.ts) ask for a role
 * decision only on routes a person signs in to. A sign-in check without this
 * mark counts as a person's, the safe default: its route then needs a role
 * check or a reason in ANY_SIGNED_IN_ROUTES.
 *
 * The role guard accepts the mark only on the public API's routes (paths
 * under /public/v1, PUBLIC_API_PREFIX in role-routes.ts): anywhere else a
 * platform-key check stops the start, so the mark cannot be used to slip a
 * route past the role guard (issue #93).
 */
const platformKeyChecks = new WeakSet<object>();

/** Marks a platform-key check (also a sign-in check) and returns the same function. */
export function markPlatformKeyCheck<T extends (...args: never[]) => unknown>(check: T): T {
  platformKeyChecks.add(check);
  return markSignInCheck(check);
}

/** True when the value is a marked sign-in check for a person (not a platform key). */
export function isPersonSignInCheck(value: unknown): boolean {
  return isSignInCheck(value) && !platformKeyChecks.has(value as object);
}

/** True when the value is a function marked with markPlatformKeyCheck. */
export function isPlatformKeyCheck(value: unknown): boolean {
  return typeof value === "function" && platformKeyChecks.has(value);
}
