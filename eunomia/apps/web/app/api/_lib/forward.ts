import { NextResponse } from "next/server";
import { withUpstreamAuth, type UpstreamAuth } from "./upstream-auth";

/**
 * Shared "pass this call on to the Eunomia API" helper for the web server's own
 * routes (app/api/*). Each route names ONE fixed upstream path; nothing here
 * ever builds a path from what the browser sent, so a route can only reach the
 * API address it was written for.
 */

/** How long we wait for the API before giving up: 10 s, long enough for a slow database, short enough that the screen is not left hanging. */
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
/** The timeout setting is only honoured between 0.1 s and 30 s; anything else falls back to the default. */
const MIN_UPSTREAM_TIMEOUT_MS = 100;
const MAX_UPSTREAM_TIMEOUT_MS = 30_000;
/** Largest request body passed on: 8 KiB. Goals, votes and write confirmations are a few hundred bytes. */
export const DEFAULT_MAX_BODY_BYTES = 8 * 1024;
/** Largest body for the developer tools that carry free text (labels, eval rows): 32 KiB. A 2,000-character note can take up to 8,000 bytes, and a row can hold ten passages as well. */
export const DEV_BODY_BYTES = 32 * 1024;

/** The only request headers passed to the API; everything else the browser sent is dropped. The Authorization header is not copied from the browser: see resolveUpstreamAuth. */
const FORWARDED_REQUEST_HEADERS = ["content-type", "idempotency-key"] as const;

class RequestBodyTooLargeError extends Error {}

export function resolveUpstreamTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS;
  if (!raw) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  const parsed = Number.parseInt(raw, 10);
  if (
    !Number.isFinite(parsed) ||
    parsed < MIN_UPSTREAM_TIMEOUT_MS ||
    parsed > MAX_UPSTREAM_TIMEOUT_MS
  ) {
    return DEFAULT_UPSTREAM_TIMEOUT_MS;
  }
  return parsed;
}

/** The API's address as the web server knows it (same order the other routes use). */
export function resolveApiBaseUrl(env: Record<string, string | undefined> = process.env): string {
  return env.EUNOMIA_API_URL ?? env.NEXT_PUBLIC_EUNOMIA_API_URL ?? "http://localhost:8787";
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    received += chunk.value.byteLength;
    if (received > maxBytes) throw new RequestBodyTooLargeError();
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * A path segment taken from the address (for example a write id) must be a
 * plain id: letters, digits, "-" and "_", at most 128 characters. Returns the
 * id, or null when it is not safe to put in the upstream path.
 */
export function safePathId(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

export type ForwardOptions = {
  /** The one upstream path this route serves, for example "/v1/goal". */
  upstreamPath: string;
  /** Name used in the error message the screen may show, for example "Goal". */
  label: string;
  /** Largest body to pass on, in bytes; defaults to 8 KiB. */
  maxBodyBytes?: number;
  /**
   * How long to wait for the API, in milliseconds. Leave it out for the usual
   * wait (10 s by default). Only a route whose work is known to take longer,
   * and says why next to its value, should set it.
   */
  timeoutMs?: number;
  /**
   * For a call the API answers without sign-in (for example branding): with
   * sign-in on and nobody signed in, still call the API, without a token.
   */
  allowAnonymous?: boolean;
  /**
   * For a reviewer's decision: pass the call on only when the person behind it
   * is the one who opened the decision (upstream-auth.ts, `openedByRefusal`).
   */
  requireOpenedBy?: boolean;
  /**
   * For the staff page's staff check: with sign-in on, the answer names who
   * the call was made for in CHECKED_AS_HEADER, so the page keeps the answer
   * under that person, not under the person it believed was signed in
   * (issue #240, item 4).
   */
  reportViewer?: boolean;
};

/**
 * The answer header that names who a call was made for (`signed-in:<subject>`,
 * encodeURIComponent'd), set only by routes with `reportViewer`. The same name
 * as CHECKED_AS_HEADER in apps/web/app/admin/model/admin-access.ts (a test
 * checks that they match).
 */
export const CHECKED_AS_HEADER = "x-eunomia-checked-as";

/**
 * Set on every answer passed back from the API: each one is for the person
 * behind the call (the staff check above all, issue #243, item 2), so no
 * browser or shared cache may keep it or hand it to someone else. The five
 * routes that build their own answers (challenges, approvals/:approvalId,
 * traces/:traceId, chat and realtime/stream) set it too (issue #246); the
 * stream adds "no-transform" so proxies pass each event on unchanged.
 */
export const FORWARDED_CACHE_CONTROL = "private, no-store";

/**
 * Sends the browser's call on to the API and hands back the API's status and
 * body. With sign-in off, the browser's own Authorization header (the demo
 * token) is passed on unchanged. With sign-in on, the token comes from the
 * session cookie and the browser's header is ignored (see resolveUpstreamAuth).
 * A slow or unreachable API gives 502 with
 * `upstreamUnavailable: true`, like the other routes.
 */
export function forwardToApi(request: Request, options: ForwardOptions): Promise<Response> {
  return withUpstreamAuth(
    request,
    { allowAnonymous: options.allowAnonymous, requireOpenedBy: options.requireOpenedBy },
    (auth) => forwardWithAuth(request, options, auth),
  );
}

async function forwardWithAuth(
  request: Request,
  options: ForwardOptions,
  auth: Extract<UpstreamAuth, { ok: true }>,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && method !== "DELETE";

  let body: string | undefined;
  if (hasBody) {
    try {
      body = await readBoundedBody(request, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json(
          { error: `${options.label} request body is too large.` },
          { status: 413 },
        );
      }
      return NextResponse.json(
        { error: `Invalid ${options.label} request body.` },
        { status: 400 },
      );
    }
  }

  const headers: Record<string, string> = {
    accept: request.headers.get("accept") ?? "application/json",
  };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  if (auth.authorization) headers.authorization = auth.authorization;
  if (hasBody && !headers["content-type"]) headers["content-type"] = "application/json";

  const upstreamUrl = new URL(options.upstreamPath, resolveApiBaseUrl());
  const controller = new AbortController();
  // The browser cancelling (closing the page, pressing stop) stops the API call too.
  const stopWhenBrowserLeaves = () => controller.abort();
  request.signal?.addEventListener("abort", stopWhenBrowserLeaves, { once: true });
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? resolveUpstreamTimeoutMs(),
  );
  try {
    const upstream = await fetch(upstreamUrl, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = await upstream.text();
    const responseHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    responseHeaders.set("cache-control", FORWARDED_CACHE_CONTROL);
    if (options.reportViewer && auth.viewer)
      responseHeaders.set(CHECKED_AS_HEADER, encodeURIComponent(auth.viewer));
    // A 204 or 304 answer must not carry a body.
    const noBody = upstream.status === 204 || upstream.status === 304;
    return new Response(noBody ? null : payload, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    request.signal?.removeEventListener("abort", stopWhenBrowserLeaves);
    return NextResponse.json(
      { error: `${options.label} upstream unavailable.`, upstreamUnavailable: true },
      { status: 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
