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
