import { NextResponse } from "next/server";
import {
  FORWARDED_CACHE_CONTROL,
  resolveApiBaseUrl,
  resolveUpstreamTimeoutMs,
} from "../../_lib/forward";
import { withUpstreamAuth, type UpstreamAuth } from "../../_lib/upstream-auth";

/**
 * Same-origin pass-through to the API's live event feed (`/v1/realtime/stream`,
 * a Server-Sent Events stream: one long-lived response that keeps sending
 * events). Unlike the other routes it must not wait for the whole answer: each
 * event goes to the browser as soon as the API sends it.
 */

/** Never cached or pre-rendered: every call is a live connection. */
export const dynamic = "force-dynamic";
/** The Node runtime keeps the connection open and streams the body; the Edge runtime would limit how long it can stay open. */
export const runtime = "nodejs";

/** The one upstream path this route serves. */
const UPSTREAM_PATH = "/v1/realtime/stream";

/** The only request headers passed to the API; everything else the browser sent is dropped. The Authorization header is decided by resolveUpstreamAuth, not copied. */
const FORWARDED_REQUEST_HEADERS = ["accept"] as const;

/** The renewed session cookies (if any) are put on the answer before the stream is returned: cookies cannot be added once the body has started. */
export const GET = (request: Request): Promise<Response> =>
  withUpstreamAuth(request, {}, (auth) => stream(request, auth));

async function stream(
  request: Request,
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (auth.authorization) headers.authorization = auth.authorization;
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  if (!headers.accept) headers.accept = "text/event-stream";

  // One controller stops the upstream call, for either of two reasons: the
  // browser went away, or the API took too long to answer.
  const controller = new AbortController();
  const stopUpstream = () => controller.abort();
  if (request.signal.aborted) controller.abort();
  else request.signal.addEventListener("abort", stopUpstream, { once: true });

  // The timeout covers only the wait for the API's response headers (the same
  // 10 s default as the other routes). Once they arrive it is cleared: the
  // stream itself has no time limit, because it is meant to stay open.
  const connectTimer = setTimeout(stopUpstream, resolveUpstreamTimeoutMs());
  try {
    const upstream = await fetch(new URL(UPSTREAM_PATH, resolveApiBaseUrl()), {
      method: "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
    });
    clearTimeout(connectTimer);

    const responseHeaders = new Headers();
    if (upstream.ok) {
      responseHeaders.set("content-type", "text/event-stream; charset=utf-8");
      responseHeaders.set("connection", "keep-alive");
    } else {
      // An error (for example 401 or 403) keeps the API's own status and type,
      // so the chat page can still tell a sign-in problem from an outage.
      const contentType = upstream.headers.get("content-type");
      if (contentType) responseHeaders.set("content-type", contentType);
      // A refusal over the API's stream caps (429) says how long to wait.
      const retryAfter = upstream.headers.get("retry-after");
      if (retryAfter) responseHeaders.set("retry-after", retryAfter);
    }
    // The events are one person's, so no browser or shared cache may keep
    // them ("private, no-store", issue #246). "no-transform" stops proxies
    // compressing or re-chunking the events; "x-accel-buffering: no" tells
    // nginx-style proxies not to hold them back.
    responseHeaders.set("cache-control", `${FORWARDED_CACHE_CONTROL}, no-transform`);
    responseHeaders.set("x-accel-buffering", "no");

    const noBody = upstream.status === 204 || upstream.status === 304;
    // The body is handed on as a stream, never read here. If the browser
    // closes the response, cancelling it also closes the API's body.
    return new Response(noBody ? null : upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    clearTimeout(connectTimer);
    request.signal.removeEventListener("abort", stopUpstream);
    return NextResponse.json(
      { error: "Realtime stream upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}
