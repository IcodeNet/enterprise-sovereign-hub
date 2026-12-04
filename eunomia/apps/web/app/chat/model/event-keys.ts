import type { RealtimeEvent } from "./types";

/**
 * A key per live event that stays with the event as newer ones arrive on top.
 * The list used `timestamp-index`, so every new event shifted the keys and
 * React gave an opened "Trace JSON" panel to a different event (found
 * 2026-11-04 through a flaky e2e test). Two events alike in time, type and
 * trace are told apart by counting from the oldest end, which never moves.
 */
export function eventKeys(events: readonly RealtimeEvent[]): string[] {
  const seen = new Map<string, number>();
  const keys: string[] = Array.from({ length: events.length });
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    const base = `${event.timestamp}|${event.type}|${event.traceId ?? ""}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    keys[i] = count === 0 ? base : `${base}|${count}`;
  }
  return keys;
}
