/**
 * The maintenance switch (design review section 4): a small file, read on
 * every customer turn, so an operator can switch it on and off without a
 * restart. {"until": "<ISO time>"} means customer turns get 503 maintenance
 * with Retry-After until then. A file that exists but cannot be read is
 * treated as "on" (fail closed): it was created on purpose.
 */
import { readFile } from "node:fs/promises";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";

const UNREADABLE_RETRY_SECONDS = 60;

export type MaintenanceState =
  | { on: false }
  | { on: true; retryAfterSeconds: number; reason: string };

export async function readMaintenance(
  file: string,
  now: number = Date.now(),
): Promise<MaintenanceState> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return { on: false };
    return {
      on: true,
      retryAfterSeconds: UNREADABLE_RETRY_SECONDS,
      reason: "switch file unreadable",
    };
  }
  try {
    const until = Date.parse((JSON.parse(text) as { until?: unknown }).until as string);
    if (Number.isNaN(until)) throw new Error("no valid until");
    if (until <= now) return { on: false };
    return { on: true, retryAfterSeconds: Math.ceil((until - now) / 1_000), reason: "scheduled" };
  } catch {
    return { on: true, retryAfterSeconds: UNREADABLE_RETRY_SECONDS, reason: "switch file invalid" };
  }
}

export function maintenanceResponse(retryAfterSeconds: number, reference: string) {
  return {
    headers: { "retry-after": String(retryAfterSeconds) },
    body: errorReplyBody(new TurnError("maintenance", "maintenance switch on"), reference),
  };
}
