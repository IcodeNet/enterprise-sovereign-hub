/**
 * Signing in a platform's server. Fails closed: an unknown, revoked or expired
 * key is 401, the wrong scope 403, and a key store that cannot answer 503,
 * never let through. The secret itself is never logged.
 * Every refusal carries a random trace id from sendPublicError (errors.ts).
 */
import { markPlatformKeyCheck } from "../auth/sign-in-check.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { isDatabaseUnavailableError } from "../shared/database-unavailable.js";
import {
  LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS,
  type RateDecision,
  type RateLimiter,
} from "../shared/rate-limit.js";
import { sendPublicError } from "./errors.js";
import {
  hashSecret,
  keyIsLive,
  type KeyScope,
  type PlatformKey,
  type PlatformKeyStore,
} from "./keys.js";

declare module "fastify" {
  interface FastifyRequest {
    platformKey?: PlatformKey;
  }
}

/** A live key's calls a minute when EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE is unset or not a number. */
export const DEFAULT_PUBLIC_KEY_LIMIT_PER_MINUTE = 600;

/** The calls a minute each platform key may make (server.ts builds the key limiter from this). */
export function publicKeyLimitPerMinute(env: NodeJS.ProcessEnv = process.env): number {
  return Number(env.EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE) || DEFAULT_PUBLIC_KEY_LIMIT_PER_MINUTE;
}

/** The scope each platform-key check asks for, so the Policy Studio can list routes by scope. */
const checkScopes = new WeakMap<object, KeyScope>();

/** The scope a route step asks for when it is a platform-key check made here, else undefined. */
export function platformKeyScopeOf(step: unknown): KeyScope | undefined {
  return typeof step === "function" ? checkScopes.get(step) : undefined;
}

/** Last-used is a hint for spotting dead keys: at most one write a minute per key. */
const TOUCH_EVERY_MS = 60_000;

export function platformAuthenticator(
  store: PlatformKeyStore,
  options: { limiter?: RateLimiter; now?: () => number } = {},
) {
  const now = options.now ?? Date.now;
  return (scope: KeyScope) => {
    const check = markPlatformKeyCheck(async (request: FastifyRequest, reply: FastifyReply) => {
      const header = request.headers.authorization ?? "";
      const secret = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
      if (secret === "") {
        return sendPublicError(reply, 401, "unauthenticated", "A platform key is required.");
      }
      let key: PlatformKey | null;
      try {
        key = await store.findByHash(hashSecret(secret));
      } catch (error) {
        request.log.error({ err: error, alert: true }, "platform key store unavailable");
        // The same wait as the other 503s: nothing has been done yet, so a retry is safe.
        reply.header("retry-after", String(LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS));
        return sendPublicError(reply, 503, "unavailable", "Keys cannot be checked right now.", {
          retryable: true,
        });
      }
      if (!key || !keyIsLive(key, now())) {
        return sendPublicError(reply, 401, "unauthenticated", "This key is not valid.");
      }
      if (key.scope !== scope) {
        return sendPublicError(reply, 403, "permission_denied", `This route needs a ${scope} key.`);
      }
      let decision: RateDecision;
      try {
        decision = (await options.limiter?.take(key.keyId)) ?? { allowed: true };
      } catch (error) {
        // Fail closed, as for the key store: 503 while the database is unreachable, else 500.
        const unavailable = isDatabaseUnavailableError(error);
        request.log.error(
          { err: error, keyId: key.keyId, ...(unavailable ? {} : { alert: true }) },
          unavailable ? "key rate limit store unreachable" : "key rate limit store failed",
        );
        if (!unavailable) {
          return sendPublicError(reply, 500, "internal", "The key's limit could not be checked.");
        }
        reply.header("retry-after", String(LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS));
        return sendPublicError(reply, 503, "unavailable", "Keys cannot be checked right now.", {
          retryable: true,
        });
      }
      if (!decision.allowed) {
        reply.header("retry-after", String(decision.retryAfterSeconds));
        return sendPublicError(reply, 429, "resource_exhausted", "This key is over its limit.", {
          retryable: true,
        });
      }
      request.platformKey = key;
      if (key.lastUsedAt === null || now() - Date.parse(key.lastUsedAt) > TOUCH_EVERY_MS) {
        store.touch(key.keyId, new Date(now()).toISOString()).catch((error: unknown) => {
          request.log.warn({ err: error, keyId: key.keyId }, "could not record key use");
        });
      }
    });
    checkScopes.set(check, scope);
    return check;
  };
}
