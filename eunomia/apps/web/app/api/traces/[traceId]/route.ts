import { NextResponse } from "next/server";
import { FORWARDED_CACHE_CONTROL } from "../../_lib/forward";
import { withUpstreamAuth, type UpstreamAuth } from "../../_lib/upstream-auth";

const UPSTREAM_TRACE_ROUTE_PREFIX = "/v1/traces/";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;

function resolveTraceUpstreamTimeoutMs(): number {
  const raw = process.env.EUNOMIA_WEB_TRACE_UPSTREAM_TIMEOUT_MS;
  if (!raw) return DEFAULT_UPSTREAM_TIMEOUT_MS;

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 100 || parsed > 30_000) {
    return DEFAULT_UPSTREAM_TIMEOUT_MS;
  }

  return parsed;
}

function resolveApiBaseUrl(): string {
  return (
    process.env.EUNOMIA_API_URL ??
    process.env.NEXT_PUBLIC_EUNOMIA_API_URL ??
    "http://localhost:8787"
  );
}

async function fetchWithTimeout(url: URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * Server-side same-origin trace adapter. This keeps browser trace-export calls
 * on `/api/*` routes while forwarding auth to the Eunomia API trace endpoint.
 */
export const GET = (
  request: Request,
  context: { params: Promise<{ traceId: string }> },
): Promise<Response> => withUpstreamAuth(request, {}, (auth) => getTrace(request, context, auth));

async function getTrace(
  request: Request,
  context: { params: Promise<{ traceId: string }> },
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const { traceId } = await context.params;
  if (!traceId) {
    return NextResponse.json({ error: "Missing trace id." }, { status: 400 });
  }

  const safeTraceId = encodeURIComponent(traceId);
  const upstreamUrl = new URL(`${UPSTREAM_TRACE_ROUTE_PREFIX}${safeTraceId}`, resolveApiBaseUrl());
  const authorization = auth.authorization;
  const accept = request.headers.get("accept") ?? "application/json";

  try {
    const upstream = await fetchWithTimeout(
      upstreamUrl,
      {
        method: "GET",
        headers: {
          accept,
          ...(authorization ? { authorization } : {}),
        },
        cache: "no-store",
      },
      resolveTraceUpstreamTimeoutMs(),
    );

    const payload = await upstream.text();
    // One person's trace: no browser or shared cache may keep it (issue #246).
    const responseHeaders = new Headers({ "cache-control": FORWARDED_CACHE_CONTROL });
    const upstreamContentType = upstream.headers.get("content-type");

    if (upstreamContentType) {
      responseHeaders.set("content-type", upstreamContentType);
    }

    return new Response(payload, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      { error: "Trace upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}
