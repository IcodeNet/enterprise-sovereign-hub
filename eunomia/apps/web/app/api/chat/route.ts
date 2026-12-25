import { NextResponse } from "next/server";
import { FORWARDED_CACHE_CONTROL } from "../_lib/forward";
import { withUpstreamAuth, type UpstreamAuth } from "../_lib/upstream-auth";

const UPSTREAM_CHAT_ROUTE = "/v1/chat";
/**
 * Longer than the API's own turn deadline (20 s, EUNOMIA_TURN_DEADLINE_MS):
 * a shorter wait here showed a slow turn as failed while the API finished
 * it, and the retry ran it again (found 2026-11-05).
 */
const DEFAULT_UPSTREAM_TIMEOUT_MS = 25_000;
const MAX_UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_CHAT_REQUEST_BYTES = 16 * 1024;

class RequestBodyTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Chat request body exceeds ${limitBytes} bytes.`);
    this.name = "RequestBodyTooLargeError";
  }
}

function resolveUpstreamTimeoutMs(): number {
  const raw = process.env.EUNOMIA_WEB_CHAT_UPSTREAM_TIMEOUT_MS;
  if (!raw) return DEFAULT_UPSTREAM_TIMEOUT_MS;

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 100 || parsed > MAX_UPSTREAM_TIMEOUT_MS) {
    return DEFAULT_UPSTREAM_TIMEOUT_MS;
  }

  return parsed;
}

async function readBoundedRequestBody(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += chunk.value.byteLength;
    if (received > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes);
    }
    text += decoder.decode(chunk.value, { stream: true });
  }

  text += decoder.decode();
  return text;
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
 * Server-side adapter that keeps browser chat requests on same-origin Next.js
 * routes while forwarding auth and payload to the Eunomia API chat endpoint.
 */
export const POST = (request: Request): Promise<Response> =>
  withUpstreamAuth(request, {}, (auth) => postChat(request, auth));

async function postChat(
  request: Request,
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const upstreamUrl = new URL(UPSTREAM_CHAT_ROUTE, resolveApiBaseUrl());
  const authorization = auth.authorization;
  const contentType = request.headers.get("content-type") ?? "application/json";
  const idempotencyKey = request.headers.get("idempotency-key");
  let body: string;

  try {
    body = await readBoundedRequestBody(request, MAX_CHAT_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid chat request body." }, { status: 400 });
  }

  try {
    const upstream = await fetchWithTimeout(
      upstreamUrl,
      {
        method: "POST",
        headers: {
          "content-type": contentType,
          ...(authorization ? { authorization } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        body,
        cache: "no-store",
      },
      resolveUpstreamTimeoutMs(),
    );

    const payload = await upstream.text();
    // The reply is one person's: no browser or shared cache may keep it (issue #246).
    const responseHeaders = new Headers({ "cache-control": FORWARDED_CACHE_CONTROL });
    const upstreamContentType = upstream.headers.get("content-type");
    const upstreamTraceId = upstream.headers.get("x-trace-id");

    if (upstreamContentType) {
      responseHeaders.set("content-type", upstreamContentType);
    }
    if (upstreamTraceId) {
      responseHeaders.set("x-trace-id", upstreamTraceId);
    }
    // The maintenance banner says when Eunomia is back; without this it could only guess.
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) {
      responseHeaders.set("retry-after", retryAfter);
    }
    const replayed = upstream.headers.get("idempotent-replayed");
    if (replayed) {
      responseHeaders.set("idempotent-replayed", replayed);
    }

    return new Response(payload, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      { error: "Chat upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}
