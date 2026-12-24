import type { FastifyReply, FastifyRequest } from "fastify";
import { DEMO_AUTH_TOKEN_MAP } from "./demo-tokens.js";
import { errorReplyBody } from "../errors/catalogue.js";
import { AuthUnavailableError, type AuthenticatedUser, type IdentityResolver } from "./identity.js";
import { createOidcIdentityResolver, oidcSettingsFromEnv } from "./oidc-identity-resolver.js";
import { markSignInCheck } from "./sign-in-check.js";

export { AuthUnavailableError, type AuthenticatedUser, type IdentityResolver } from "./identity.js";

type TokenIdentity = { customerId: string; role: "customer" | "reviewer" };
/**
 * The configured tokens, held in a Map so a token is looked up only among the
 * list's own entries, never among names every plain object has.
 */
type TokenMap = ReadonlyMap<string, TokenIdentity>;
type BearerAuthenticationResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; error: "missing bearer token" | "invalid bearer token" }
  | { ok: false; error: "auth unavailable"; cause: unknown };

const DEFAULT_TOKEN_MAP: TokenMap = new Map(Object.entries(DEMO_AUTH_TOKEN_MAP));

function allowDemoFallbackForTests(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "test";
}

function isTokenEntry(value: unknown): value is { customerId: string; role?: unknown } {
  if (typeof value !== "object" || value === null) return false;
  const customerId: unknown = (value as { customerId?: unknown }).customerId;
  return typeof customerId === "string" && customerId !== "";
}

function parseTokenMap(raw: string): TokenMap | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const output = new Map<string, TokenIdentity>();
    for (const [tokenId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isTokenEntry(value)) continue;
      const role = value.role === "reviewer" ? "reviewer" : "customer";
      output.set(tokenId, { customerId: value.customerId, role });
    }
    return output.size > 0 ? output : null;
  } catch {
    return null;
  }
}

function loadTokenMap(env: NodeJS.ProcessEnv): TokenMap {
  const preferredRaw = env.EUNOMIA_AUTH_TOKENS_JSON?.trim();
  const legacyRaw = env.EUNOMIA_DEMO_TOKENS?.trim();
  const raw = preferredRaw !== undefined && preferredRaw !== "" ? preferredRaw : legacyRaw;

  if (raw === undefined || raw.trim() === "") {
    if (allowDemoFallbackForTests(env)) {
      return DEFAULT_TOKEN_MAP;
    }

    throw new Error(
      "Missing auth token map. Set EUNOMIA_AUTH_TOKENS_JSON (or legacy EUNOMIA_DEMO_TOKENS), or configure organisation sign-in with EUNOMIA_OIDC_ISSUER, EUNOMIA_OIDC_AUDIENCE and EUNOMIA_OIDC_JWKS_URL. Demo-token fallback is allowed only in tests.",
    );
  }

  const parsed = parseTokenMap(raw);
  if (parsed === null) {
    if (allowDemoFallbackForTests(env)) {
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
      // Only the list's own entries count, and only with a customer id and a known role.
      const identity = tokenMap.get(tokenId);
      return identity !== undefined &&
        isTokenEntry(identity) &&
        (identity.role === "customer" || identity.role === "reviewer")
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

/**
 * Production must not accept the demo sign-in tokens published in this
 * repository (auth/demo-tokens.ts): anyone could use them. A showcase that
 * wants them on purpose sets EUNOMIA_ALLOW_DEMO_SIGN_IN=on, exactly that word,
 * like EUNOMIA_ALLOW_FILE_STORES.
 */
function assertNoPublishedDemoTokensInProduction(tokenMap: TokenMap, env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV !== "production") return;
  const published = [...tokenMap.keys()].filter((token) =>
    Object.hasOwn(DEMO_AUTH_TOKEN_MAP, token),
  );
  if (published.length === 0) return;
  if (env.EUNOMIA_ALLOW_DEMO_SIGN_IN === "on") {
    console.warn(
      `[eunomia-auth] EUNOMIA_ALLOW_DEMO_SIGN_IN=on: production accepts ${published.length} published demo sign-in token(s)`,
    );
    return;
  }
  throw new Error(
    `The sign-in token list contains ${published.length} demo token(s) published in this repository (${published.join(", ")}): in production anyone could use them. Configure organisation sign-in (EUNOMIA_OIDC_ISSUER, EUNOMIA_OIDC_AUDIENCE, EUNOMIA_OIDC_JWKS_URL), use private tokens in EUNOMIA_AUTH_TOKENS_JSON, or set EUNOMIA_ALLOW_DEMO_SIGN_IN=on for a showcase on purpose.`,
  );
}

/**
 * Picks how people sign in, once, at start:
 * - organisation sign-in (OIDC) when EUNOMIA_OIDC_* is configured; the token
 *   list is then not used at all;
 * - otherwise the token list (EUNOMIA_AUTH_TOKENS_JSON), refusing published
 *   demo tokens in production (see above).
 */
export function identityResolverFromEnv(env: NodeJS.ProcessEnv = process.env): {
  method: "oidc" | "token list";
  resolver: IdentityResolver;
} {
  const oidc = oidcSettingsFromEnv(env);
  if (oidc !== null) {
    if ((env.EUNOMIA_AUTH_TOKENS_JSON ?? env.EUNOMIA_DEMO_TOKENS ?? "").trim() !== "") {
      console.warn(
        "[eunomia-auth] Organisation sign-in (OIDC) is configured, so the token list in EUNOMIA_AUTH_TOKENS_JSON / EUNOMIA_DEMO_TOKENS is ignored",
      );
    }
    return { method: "oidc", resolver: createOidcIdentityResolver(oidc) };
  }
  const tokenMap = loadTokenMap(env);
  assertNoPublishedDemoTokensInProduction(tokenMap, env);
  return { method: "token list", resolver: createTokenMapIdentityResolver(tokenMap) };
}

const authenticateConfiguredRequest = createAuthenticateRequest(identityResolverFromEnv().resolver);

export const authenticateRequest = authenticateConfiguredRequest;
export const authenticateRealtimeRequest = authenticateConfiguredRequest;
