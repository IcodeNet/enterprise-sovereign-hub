import type { LlmCall } from "../agent/llm-call.js";
import type { SpendGuard } from "./spend-guard.js";

/**
 * Adds a finished turn's model calls to the month's spend. A ledger that
 * cannot be written is logged as an error and not retried here: the next
 * turn's reservation reads the same ledger, fails, and that turn fails
 * closed, so an uncounted spend can never be followed by more spend.
 */
export async function recordSpend(
  guard: SpendGuard,
  records: readonly unknown[],
  log: { error(obj: object, msg: string): void },
): Promise<void> {
  const calls = records
    .filter(
      (record): record is { kind: "llm_call"; call: LlmCall } =>
        (record as { kind?: unknown })?.kind === "llm_call",
    )
    .map((record) => record.call);
  if (calls.length === 0) return;
  try {
    await guard.record(calls);
  } catch (error) {
    log.error({ err: error, errorClass: "spend_ledger_unavailable" }, "turn spend not recorded");
  }
}
