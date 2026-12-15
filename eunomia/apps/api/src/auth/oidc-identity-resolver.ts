import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { AuthUnavailableError, type AuthenticatedUser, type IdentityResolver } from "./identity.js";

/**
 * Sign-in through an organisation's identity provider (OIDC: OpenID Connect,
 * the standard behind "sign in with Microsoft / Google / Okta").
 *
 * The provider signs a token (a JWT: JSON Web Token) saying who the person
 * is. Eunomia checks that token itself: it was signed by one of the
 * provider's published keys (the JWKS: JSON Web Key Set, fetched from the
 * provider and cached), it was issued by the expected provider (issuer), it
 * was issued for Eunomia (audience), and it has not expired. Only then does
 * the request get a customer id and a role.
 *
 * - A token that fails any check is refused (the caller answers 401).
 * - When the provider's keys cannot be fetched at all, the request is refused
 *   as "identity service unavailable" (503), never let through.
 */
export interface OidcSettings {
  /** The provider's issuer URL; tokens must carry exactly this `iss`. */
  issuer: string;
  /** Who the token is for; tokens must list this in `aud` (Eunomia's client id). */
  audience: string;
  /** Where the provider publishes its signing keys (the JWKS URL). */
  jwksUrl: string;
  /** The token claim holding the customer id. Default: `sub` (the subject). */
  customerClaim: string;
  /** The token claim listing the person's roles. Default: `roles`. */
  rolesClaim: string;
  /** The role, inside that list, that makes someone a reviewer. */
  reviewerRole: string;
  /** Signing algorithms accepted; anything else, including unsigned, is refused. */
  algorithms: string[];
  /** Allowed clock difference with the provider, in seconds, for expiry checks. */
  clockToleranceSeconds: number;
}

const DEFAULTS = {
  customerClaim: "sub",
  rolesClaim: "roles",
  reviewerRole: "eunomia.reviewer",
  // RS256 and ES256 are what the common identity providers sign with.
  algorithms: ["RS256", "ES256"],
  clockToleranceSeconds: 30,
} as const;

/**
 * Errors that mean "this token is not acceptable": the caller answers 401.
 * Every other error (the key set could not be fetched, timed out, or was
 * malformed) means the token could not be checked: 503, fail closed.
 */
const REJECTED_TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  // Mostly a token naming something unsupported; very rarely a provider key
  // jose can't import, which would also show as 401 rather than 503.
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
];

/** Reads the settings from the environment; null when OIDC is not configured. */
export function oidcSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): OidcSettings | null {
  const issuer = env.EUNOMIA_OIDC_ISSUER?.trim() ?? "";
  const audience = env.EUNOMIA_OIDC_AUDIENCE?.trim() ?? "";
  const jwksUrl = env.EUNOMIA_OIDC_JWKS_URL?.trim() ?? "";
  if (issuer === "" && audience === "" && jwksUrl === "") return null;
  const missing = [
    ["EUNOMIA_OIDC_ISSUER", issuer],
    ["EUNOMIA_OIDC_AUDIENCE", audience],
    ["EUNOMIA_OIDC_JWKS_URL", jwksUrl],
  ]
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`OIDC sign-in is half configured: set ${missing.join(" and ")} as well.`);
  }
  if (!URL.canParse(jwksUrl)) {
    throw new Error("EUNOMIA_OIDC_JWKS_URL is not a valid web address.");
  }
  if (!jwksUrl.startsWith("https://") && env.NODE_ENV === "production") {
    throw new Error("EUNOMIA_OIDC_JWKS_URL must use https in production.");
  }
  return {
    issuer,
    audience,
    jwksUrl,
    customerClaim: env.EUNOMIA_OIDC_CUSTOMER_CLAIM?.trim() || DEFAULTS.customerClaim,
    rolesClaim: env.EUNOMIA_OIDC_ROLES_CLAIM?.trim() || DEFAULTS.rolesClaim,
    reviewerRole: env.EUNOMIA_OIDC_REVIEWER_ROLE?.trim() || DEFAULTS.reviewerRole,
    algorithms: [...DEFAULTS.algorithms],
    clockToleranceSeconds: DEFAULTS.clockToleranceSeconds,
  };
}

function roleFrom(payload: JWTPayload, settings: OidcSettings): AuthenticatedUser["role"] {
  const roles = payload[settings.rolesClaim];
  return Array.isArray(roles) && roles.includes(settings.reviewerRole) ? "reviewer" : "customer";
}

/**
 * Builds the resolver. `keys` replaces the remote key set in tests; in
 * service jose fetches the keys from `settings.jwksUrl` (5-second timeout,
 * no redirects followed), keeps them for 10 minutes, and refetches at most
 * every 30 seconds when a token names a key it hasn't seen. If a refetch
 * fails, sign-in answers 503 until the provider is reachable again; jose has
 * no "use the last good keys" option.
 */
export function createOidcIdentityResolver(
  settings: OidcSettings,
  keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(settings.jwksUrl)),
): IdentityResolver {
  return {
    async resolve(token) {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          issuer: settings.issuer,
          audience: settings.audience,
          algorithms: settings.algorithms,
          clockTolerance: settings.clockToleranceSeconds,
          requiredClaims: ["exp", settings.customerClaim],
        }));
      } catch (error) {
        if (REJECTED_TOKEN_ERRORS.some((kind) => error instanceof kind)) return null;
        throw new AuthUnavailableError("identity provider keys unavailable", { cause: error });
      }
      const customerId = payload[settings.customerClaim];
      if (typeof customerId !== "string" || customerId === "") return null;
      return {
        customerId,
        // Stable per person, not per token, so spend limits follow the person
        // across sign-ins (spend/spend-guard.ts hashes it before use). The
        // customer claim must be unique per person: a shared value such as a
        // company id would give everyone in that company one spend limit.
        tokenId: `oidc:${settings.issuer}#${customerId}`,
        role: roleFrom(payload, settings),
      };
    },
  };
}
