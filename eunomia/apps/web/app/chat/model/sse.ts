import type { RealtimeEvent } from "./types";

/**
 * Turns one SSE block (the text between two blank lines) into an event.
 * Returns null for blocks with no `data:` line and for malformed JSON, so the
 * stream keeps running when the server sends a comment or a bad payload.
 */
export function parseSseEvent(block: string): RealtimeEvent | null {
  const dataLine = block.split("\n").find((line) => line.startsWith("data:"));
  if (!dataLine) return null;
  try {
    return JSON.parse(dataLine.slice(5).trim()) as RealtimeEvent;
  } catch {
    return null;
  }
}
