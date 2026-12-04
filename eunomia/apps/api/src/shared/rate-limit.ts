/**
 * A per-customer rate limit (design review sections 2 and 17): at most N
 * turns per sliding window. It lives in this process's memory, so with several
 * API instances each counts on its own; a shared store is part of scale-out.
 * Written here rather than added as a dependency (the brief: ask first).
 */
import { errorReplyBody, TurnError } from "../errors/catalogue.js";

export interface RateLimitConfig {
  maxPerWindow: number;
  windowMs: number;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class CustomerRateLimiter {
  private readonly recent = new Map<string, number[]>();

  public constructor(
    private readonly config: RateLimitConfig,
    private readonly clock: { now(): number } = Date,
  ) {}

  public take(customerId: string): RateDecision {
    const now = this.clock.now();
    const windowStart = now - this.config.windowMs;
    const kept = (this.recent.get(customerId) ?? []).filter((at) => at > windowStart);
    if (kept.length >= this.config.maxPerWindow) {
      this.recent.set(customerId, kept);
      const oldest = kept[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.config.windowMs - now) / 1_000)),
      };
    }
    kept.push(now);
    this.recent.set(customerId, kept);
    return { allowed: true };
  }
}

export function rateLimitFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    maxPerWindow: Number(env.EUNOMIA_RATE_LIMIT_PER_MINUTE) || 30,
    windowMs: 60_000,
  };
}

/** The 429 body and Retry-After for a customer over their limit. */
export function rateLimitedResponse(retryAfterSeconds: number, reference: string) {
  return {
    headers: { "retry-after": String(retryAfterSeconds) },
    body: errorReplyBody(new TurnError("rate_limited", "customer over rate limit"), reference),
  };
}
