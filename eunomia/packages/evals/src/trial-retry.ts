/**
 * One retry for trials that fail because the machine was slow or the model
 * server was down, never because of what the model said. Without it a slow
 * reply blocked the gate looking exactly like a wrong answer; with it, a
 * hiccup is retried once and a repeat is reported as `infra_error`, which
 * still blocks, since an incomplete run must never count as a pass.
 */

const INFRA_ERROR_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"]);

/** A timeout (our own abort) or a failed connection; anything else may be a real bug. */
export function isInfraError(error: unknown): boolean {
  if (error instanceof Error || error instanceof DOMException) {
    if (error.name === "TimeoutError") return true;
    const code = (error.cause as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && INFRA_ERROR_CODES.has(code)) return true;
  }
  return false;
}

export type RetryResult<T> =
  | { ok: true; value: T; attempts: number }
  | { ok: false; error: unknown; infra: boolean; attempts: number };

export async function runWithOneRetry<T>(attempt: () => Promise<T>): Promise<RetryResult<T>> {
  for (let attempts = 1; ; attempts += 1) {
    try {
      return { ok: true, value: await attempt(), attempts };
    } catch (error) {
      const infra = isInfraError(error);
      if (!infra || attempts === 2) return { ok: false, error, infra, attempts };
    }
  }
}
