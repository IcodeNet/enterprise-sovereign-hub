import type { FastifyReply, FastifyRequest } from "fastify";
import { DEMO_AUTH_TOKEN_MAP } from "./demo-tokens.js";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";
import { markSignInCheck } from "./sign-in-check.js";

export interface AuthenticatedUser {
  customerId: string;
  tokenId: string;
  role: "customer" | "reviewer";
}

/**
 * Resolves a bearer token. Returns null for a token it does not know (401).
 * Throws when it cannot check at all, e.g. the identity service is down: that
 * is answered with 503 and the request is refused, never let through.
 */
export interface IdentityResolver {
  resolve(token: string): Promise<AuthenticatedUser | null>;
}

/** What an identity adapter throws when it cannot reach its identity service. */
export class AuthUnavailableError extends TurnError {
  public constructor(message: string, options?: { cause?: unknown }) {
    super("auth_unavailable", message, options);
    this.name = "AuthUnavailableError";
  }
}

type TokenMap = Record<string, { customerId: string; role: "customer" | "reviewer" }>;
type BearerAuthenticationResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; error: "missing bearer token" | "invalid bearer token" }
  | { ok: false; error: "auth unavailable"; cause: unknown };

const DEFAULT_TOKEN_MAP: TokenMap = DEMO_AUTH_TOKEN_MAP;

function allowDemoFallbackForTests(): boolean {
  return process.env.NODE_ENV === "test";
}

function parseTokenMap(raw: string): TokenMap | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, { customerId: string; role?: string }>;
    const output: TokenMap = {};
    for (const [tokenId, value] of Object.entries(parsed)) {
      if (typeof value?.customerId !== "string" || value.customerId === "") continue;
      const role = value.role === "reviewer" ? "reviewer" : "customer";
      output[tokenId] = { customerId: value.customerId, role };
    }
    return Object.keys(output).length > 0 ? output : null;
  } catch {
    return null;
  }
}

function loadTokenMap(): TokenMap {
  const preferredRaw = process.env.EUNOMIA_AUTH_TOKENS_JSON?.trim();
  const legacyRaw = process.env.EUNOMIA_DEMO_TOKENS?.trim();
  const raw = preferredRaw !== undefined && preferredRaw !== "" ? preferredRaw : legacyRaw;

  if (raw === undefined || raw.trim() === "") {
    if (allowDemoFallbackForTests()) {
      return DEFAULT_TOKEN_MAP;
    }

    throw new Error(
      "Missing auth token map. Set EUNOMIA_AUTH_TOKENS_JSON (or legacy EUNOMIA_DEMO_TOKENS). Demo-token fallback is allowed only in tests.",
    );
  }

  const parsed = parseTokenMap(raw);
  if (parsed === null) {
    if (allowDemoFallbackForTests()) {
      console.warn(
        '[eunomia-auth] Invalid token map config. Using demo defaults for tests. Expected JSON: {"token":{"customerId":"customer-001","role":"customer"}}',
      );
      return DEFAULT_TOKEN_MAP;
    }

    throw new Error(
      'Invalid auth token map config. Expected JSON: {"token":{"customerId":"customer-001","role":"customer"}}',
    );
  }

  if (
    legacyRaw !== undefined &&
    legacyRaw !== "" &&
    (preferredRaw === undefined || preferredRaw === "")
  ) {
    console.warn(
      "[eunomia-auth] EUNOMIA_DEMO_TOKENS is a legacy alias. Prefer EUNOMIA_AUTH_TOKENS_JSON.",
    );
  }

  return parsed;
}

function createTokenMapIdentityResolver(tokenMap: TokenMap): IdentityResolver {
  return {
    async resolve(tokenId) {
      const identity = tokenMap[tokenId];
      return identity !== undefined
        ? {
            customerId: identity.customerId,
            tokenId,
            role: identity.role,
          }
        : null;
    },
  };
}

function extractBearerToken(header: string | undefined): string | null {
  if (header === undefined || header.toLowerCase().startsWith("bearer ") === false) {
    return null;
  }

  const tokenId = header.slice(7).trim();
  return tokenId === "" ? null : tokenId;
}

async function authenticateBearerHeader(
  header: string | undefined,
  identityResolver: IdentityResolver,
): Promise<BearerAuthenticationResult> {
  const tokenId = extractBearerToken(header);
  if (tokenId === null) {
    return { ok: false, error: "missing bearer token" };
  }

  // A resolver that throws could not check the token: unavailable, not invalid.
  let identity: AuthenticatedUser | null;
  try {
    identity = await identityResolver.resolve(tokenId);
  } catch (error) {
    return { ok: false, error: "auth unavailable", cause: error };
  }
  return identity !== null
    ? { ok: true, user: identity }
    : { ok: false, error: "invalid bearer token" };
}

async function authenticateRequestHeaders(
  request: FastifyRequest,
  reply: FastifyReply,
  identityResolver: IdentityResolver,
): Promise<void> {
  const result = await authenticateBearerHeader(request.headers.authorization, identityResolver);
  if (result.ok === false && result.error === "auth unavailable") {
    // Fail closed: refuse with the catalogue's wording; the cause goes to the log only.
    request.log.error({ err: result.cause }, "identity service unavailable; request refused");
    void reply
      .status(503)
      .send(errorReplyBody(new AuthUnavailableError("identity service unavailable"), request.id));
    return;
  }
  if (result.ok === false) {
    void reply.status(401).send({ error: result.error });
    return;
  }

  request.user = result.user;
}

export function createAuthenticateRequest(identityResolver: IdentityResolver) {
  return markSignInCheck(async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticateRequestHeaders(request, reply, identityResolver);
  });
}

const authenticateDemoTokenRequest = createAuthenticateRequest(
  createTokenMapIdentityResolver(loadTokenMap()),
);

export const authenticateRequest = authenticateDemoTokenRequest;
export const authenticateRealtimeRequest = authenticateDemoTokenRequest;
