import { NextResponse } from "next/server";
import { FORWARDED_CACHE_CONTROL } from "../_lib/forward";
import { withUpstreamAuth, type UpstreamAuth } from "../_lib/upstream-auth";

const UPSTREAM_CHALLENGES_ROUTE = "/v1/challenges";
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_CHALLENGE_REQUEST_BYTES = 8 * 1024;

class RequestBodyTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Challenge request body exceeds ${limitBytes} bytes.`);
    this.name = "RequestBodyTooLargeError";
  }
}

function resolveChallengesTimeoutMs(): number {
  const raw = process.env.EUNOMIA_WEB_CHALLENGES_UPSTREAM_TIMEOUT_MS;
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

function copyResponse(upstream: Response, payload: string): Response {
  // One person's challenges: no browser or shared cache may keep them (issue #246).
  const responseHeaders = new Headers({ "cache-control": FORWARDED_CACHE_CONTROL });
  const upstreamContentType = upstream.headers.get("content-type");
  if (upstreamContentType) {
    responseHeaders.set("content-type", upstreamContentType);
  }

  return new Response(payload, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = (request: Request): Promise<Response> =>
  withUpstreamAuth(request, {}, (auth) => getChallenges(request, auth));

async function getChallenges(
  request: Request,
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const upstreamUrl = new URL(UPSTREAM_CHALLENGES_ROUTE, resolveApiBaseUrl());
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
      resolveChallengesTimeoutMs(),
    );

    return copyResponse(upstream, await upstream.text());
  } catch {
    return NextResponse.json(
      { error: "Challenges upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}

export const POST = (request: Request): Promise<Response> =>
  withUpstreamAuth(request, {}, (auth) => postChallenges(request, auth));

async function postChallenges(
  request: Request,
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const upstreamUrl = new URL(UPSTREAM_CHALLENGES_ROUTE, resolveApiBaseUrl());
  const authorization = auth.authorization;
  const contentType = request.headers.get("content-type") ?? "application/json";
  let body: string;

  try {
    body = await readBoundedRequestBody(request, MAX_CHALLENGE_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid challenge request body." }, { status: 400 });
  }

  try {
    const upstream = await fetchWithTimeout(
      upstreamUrl,
      {
        method: "POST",
        headers: {
          "content-type": contentType,
          ...(authorization ? { authorization } : {}),
        },
        body,
        cache: "no-store",
      },
      resolveChallengesTimeoutMs(),
    );

    return copyResponse(upstream, await upstream.text());
  } catch {
    return NextResponse.json(
      { error: "Challenges upstream unavailable.", upstreamUnavailable: true },
      { status: 502 },
    );
  }
}
