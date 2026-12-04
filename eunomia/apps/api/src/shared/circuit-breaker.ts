/**
 * A circuit breaker per dependency (design review section 3), in the shape
 * the intent classifier already used: after N consecutive failures the
 * breaker opens and calls are skipped until a reset window passes, then the
 * next call may try again. Two extra ways to open it, from provider replies:
 * a 429 opens it for exactly the provider's retry-after, and an exhausted
 * quota opens it until an operator resets it (retrying cannot help).
 *
 * The clock is injected so tests never depend on real time.
 */

export interface Clock {
  now(): number;
}

export interface BreakerConfig {
  failureThreshold: number;
  resetMs: number;
  clock?: Clock;
}

export interface BreakerState {
  open: boolean;
  consecutiveFailures: number;
  /** Why it is open, when a provider told us (e.g. "rate_limited", "insufficient_quota"). */
  reason: string | null;
}

export class CircuitBreaker {
  private consecutiveFailures = 0;
  /** Open until this time; Infinity means until an operator resets it. */
  private openUntil: number | null = null;
  private reason: string | null = null;
  private readonly clock: Clock;

  public constructor(private readonly config: BreakerConfig) {
    this.clock = config.clock ?? Date;
  }

  public isOpen(): boolean {
    if (this.openUntil === null) return false;
    if (this.clock.now() < this.openUntil) return true;
    // Window passed: half-open, so the next call is allowed to try.
    this.openUntil = null;
    this.consecutiveFailures = 0;
    this.reason = null;
    return false;
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openUntil = null;
    this.reason = null;
  }

  public recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.config.failureThreshold) {
      this.openUntil = this.clock.now() + this.config.resetMs;
    }
  }

  /** A 429 with retry-after: stop calling for exactly that long. */
  public openFor(ms: number, reason = "rate_limited"): void {
    this.openUntil = this.clock.now() + ms;
    this.reason = reason;
  }

  /** A failure no retry can fix (e.g. quota exhausted): open until an operator resets it. */
  public openUntilReset(reason: string): void {
    this.openUntil = Number.POSITIVE_INFINITY;
    this.reason = reason;
  }

  /** Operator action, or a test. */
  public reset(): void {
    this.recordSuccess();
  }

  public state(): BreakerState {
    return {
      open: this.isOpen(),
      consecutiveFailures: this.consecutiveFailures,
      reason: this.reason,
    };
  }
}

/** One breaker per dependency name ("compose:gpt-4o", "tool:getAccountDetails"), created on first use. */
export class BreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  public constructor(private readonly config: BreakerConfig) {}

  public get(name: string): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(this.config);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }
}
