/**
 * Zero-cost health probes (roadmap item 2): what each dependency is doing,
 * checked without spending anything. Optional dependencies never fail
 * readiness, because a turn is still answered without them (offline reply,
 * spans dropped, review requests kept in the outbox); they are reported as
 * degraded so the owner sees it.
 *
 * - Langfuse: GET /api/public/health (no auth, no cost).
 * - OpenAI: GET /v1/models (lists models; uses no tokens).
 * - Ollama: GET /api/tags (local).
 * Each probe has a short timeout, and results are cached briefly, so a load
 * balancer polling /ready never piles requests onto a slow provider.
 */
export type ProbeStatus = "ok" | "degraded" | "not configured";

export interface ProbeResult {
  status: ProbeStatus;
  detail?: string;
}

export type Probe = () => Promise<ProbeResult>;

const PROBE_TIMEOUT_MS = 2_000;
const CACHE_MS = 30_000;

/** A GET that counts as healthy on any 2xx; anything else, or no answer in time, is degraded. */
export function httpProbe(
  url: string | null,
  options: { headers?: Record<string, string>; fetchImpl?: typeof fetch } = {},
): Probe {
  return async () => {
    if (!url) return { status: "not configured" };
    try {
      const response = await (options.fetchImpl ?? fetch)(url, {
        headers: options.headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      return response.ok
        ? { status: "ok" }
        : { status: "degraded", detail: `answered ${response.status}` };
    } catch (error) {
      const timedOut = (error as { name?: string })?.name === "TimeoutError";
      return { status: "degraded", detail: timedOut ? "no answer within 2 s" : "unreachable" };
    }
  };
}

/** Runs every probe at most once per cache period; probes run side by side. */
export class DependencyProbes {
  private cached: { at: number; results: Record<string, ProbeResult> } | null = null;

  public constructor(
    private readonly probes: Record<string, Probe>,
    private readonly now: () => number = Date.now,
    /** Where a probe's real error goes (the server log), since the answer stays generic. */
    private readonly onError: (name: string, error: unknown) => void = () => undefined,
  ) {}

  public async check(): Promise<Record<string, ProbeResult>> {
    if (this.cached && this.now() - this.cached.at < CACHE_MS) return this.cached.results;
    const entries = await Promise.all(
      Object.entries(this.probes).map(async ([name, probe]) => {
        try {
          return [name, await probe()] as const;
        } catch (error) {
          // /ready is public, so a probe's own error text (which can name hosts) is never shown.
          this.onError(name, error);
          return [name, { status: "degraded" as const, detail: "probe failed" }] as const;
        }
      }),
    );
    const results = Object.fromEntries(entries);
    this.cached = { at: this.now(), results };
    return results;
  }
}
