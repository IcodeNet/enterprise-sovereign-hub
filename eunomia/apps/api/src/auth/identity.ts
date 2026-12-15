import { TurnError } from "../errors/catalogue.js";

/**
 * Who is signed in, as every sign-in method reports it. Kept in its own file
 * so the sign-in methods (token list, OIDC) and auth.ts, which picks one, can
 * all use it without importing each other.
 */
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
