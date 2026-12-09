import { NextResponse } from "next/server";
import { WebOidcConfigError, webOidcSettingsFromEnv } from "./oidc";
import { refuseCrossSiteChange } from "./origin";
import { readSession } from "./session";

/**
 * Decides which Authorization header a server route sends to the API.
 *  - Sign-in off: whatever the browser sent (the demo token), as before.
 *  - Sign-in on: the signed-in session's access token, and the browser's own
 *    Authorization header is ignored. No session gives 401 and the API is not
 *    called. Changing calls also pass the cross-site `Origin` check (403).
 */
export type UpstreamAuth =
  | { ok: true; authorization: string | null }
  | { ok: false; response: Response };

export function resolveUpstreamAuth(
  request: Request,
  options: { allowAnonymous?: boolean } = {},
): UpstreamAuth {
  let settings;
  try {
    settings = webOidcSettingsFromEnv();
  } catch (error) {
    if (!(error instanceof WebOidcConfigError)) throw error;
    return { ok: false, response: NextResponse.json({ error: error.message }, { status: 500 }) };
  }
  if (!settings) return { ok: true, authorization: request.headers.get("authorization") };

  const refused = refuseCrossSiteChange(request, settings.redirectUri);
  if (refused) return { ok: false, response: refused };

  const session = readSession(request, settings.sessionSecret);
  if (session) return { ok: true, authorization: `Bearer ${session.accessToken}` };
  if (options.allowAnonymous) return { ok: true, authorization: null };
  return { ok: false, response: NextResponse.json({ error: "not signed in" }, { status: 401 }) };
}
