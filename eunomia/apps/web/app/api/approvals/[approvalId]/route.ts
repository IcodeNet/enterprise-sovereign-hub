import { NextResponse } from "next/server";
import { FORWARDED_CACHE_CONTROL } from "../../_lib/forward";
import { withUpstreamAuth, type UpstreamAuth } from "../../_lib/upstream-auth";

const UPSTREAM_APPROVAL_ROUTE_PREFIX = "/v1/approvals/";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;

function resolveApprovalTimeoutMs(): number {
  const raw = process.env.EUNOMIA_WEB_APPROVAL_UPSTREAM_TIMEOUT_MS;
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
 * Same-origin approval adapter used by polling hooks in the chat UI.
 */
export const GET = (
  request: Request,
  context: { params: Promise<{ approvalId: string }> },
): Promise<Response> =>
  withUpstreamAuth(request, {}, (auth) => getApproval(request, context, auth));

async function getApproval(
  request: Request,
  context: { params: Promise<{ approvalId: string }> },
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const { approvalId } = await context.params;
  if (!approvalId) {
    return NextResponse.json({ error: "Missing approval id." }, { status: 400 });
  }

  const safeApprovalId = encodeURIComponent(approvalId);
  const upstreamUrl = new URL(
    `${UPSTREAM_APPROVAL_ROUTE_PREFIX}${safeApprovalId}`,
    resolveApiBaseUrl(),
  );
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
      resolveApprovalTimeoutMs(),
    );

    const payload = await upstream.text();
    // One person's approval: no browser or shared cache may keep it (issue #246).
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
      { error: "Approval upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}
