/**
 * A mark for the functions that really check who is calling (a bearer token
 * or a platform key). The start-up guard in open-routes.ts accepts a route
 * only if one of its preHandlers carries this mark, so a route whose only
 * step does something else (an idempotency check, a rate limit) can't pass
 * as signed in (E02, enterprise authentication, issue #3).
 *
 * Symbol.for gives one shared key even if this module were loaded twice.
 */
const SIGN_IN_CHECK = Symbol.for("eunomia.signInCheck");

/** Marks a sign-in check and returns the same function. */
export function markSignInCheck<T extends (...args: never[]) => unknown>(check: T): T {
  Object.defineProperty(check, SIGN_IN_CHECK, { value: true });
  return check;
}

export function isSignInCheck(value: unknown): boolean {
  return (
    typeof value === "function" &&
    (value as unknown as Record<symbol, unknown>)[SIGN_IN_CHECK] === true
  );
}
