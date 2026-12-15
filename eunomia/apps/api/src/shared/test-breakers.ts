import {
  BreakerRegistry,
  type DependencyBreaker,
  type DependencyBreakers,
} from "./circuit-breaker.js";

/**
 * Records every breaker name a turn asks for, all closed: lets a wiring test
 * see that a channel was given the server's breakers. Tests only.
 */
export class RecordingBreakers implements DependencyBreakers {
  public readonly asked: string[] = [];
  private readonly inner = new BreakerRegistry({ failureThreshold: 3, resetMs: 30_000 });

  public get(name: string): DependencyBreaker {
    this.asked.push(name);
    return this.inner.get(name);
  }
}
