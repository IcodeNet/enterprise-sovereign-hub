import { NextResponse } from "next/server";

/**
 * Cross-site request protection (decision 0003, step 2). With a cookie
 * session, another website can make the browser send the cookie along with a
 * request it started. So when sign-in is on, every call that changes something
 * (POST, PUT, PATCH, DELETE) must carry an `Origin` header equal to this web
 * app's own address, which the browser sets and a page on another site cannot
 * change. Reads (GET, HEAD) are not affected.
 */

const CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** The web app's own origin (scheme, host and port), taken from the sign-in callback address. */
export function expectedOrigin(redirectUri: string): string {
  return new URL(redirectUri).origin;
}

/**
 * Null when the request may go on; otherwise the 403 answer to send.
 * `redirectUri` is null when sign-in is off, which turns the check off.
 */
export function refuseCrossSiteChange(
  request: Request,
  redirectUri: string | null,
): Response | null {
  if (redirectUri === null) return null;
  if (!CHANGING_METHODS.has(request.method.toUpperCase())) return null;
  if (request.headers.get("origin") === expectedOrigin(redirectUri)) return null;
  return NextResponse.json({ error: "cross-site request refused" }, { status: 403 });
}
