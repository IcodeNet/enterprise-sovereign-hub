import { type MutableRefObject, useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import { nextRetryDelayMs, sleep, streamRetryDelayMs } from "../model/retry";
import { parseSseEvent } from "../model/sse";
import type { RealtimeEvent, StreamStatus } from "../model/types";

const MAX_EVENTS = 25;

/**
 * Reads the realtime event stream for one token, reconnecting with backoff.
 * Uses fetch (not EventSource) because the stream needs an Authorization header.
 * Events and status reset whenever the token changes.
 */
export function useRealtimeStream(token: string, currentTokenRef: MutableRefObject<string>) {
  const [events, setEvents] = useState<RealtimeEvent[]>([]);
  const [status, setStatus] = useState<StreamStatus>("waiting");

  useEffect(() => {
    setEvents([]);
    setStatus("waiting");
    if (!token) return;

    const controller = new AbortController();
    const isStale = () => controller.signal.aborted || currentTokenRef.current !== token;

    const streamLoop = async () => {
      let attempts = 0;
      while (!controller.signal.aborted) {
        try {
          const response = await fetch(ROUTES.realtimeStream, {
            headers: authHeaders(token, { Accept: "text/event-stream" }),
            signal: controller.signal,
          });

          if (response.status === 401 || response.status === 403) {
            setStatus("auth-failed");
            return;
          }

          if (!response.ok || !response.body) {
            attempts += 1;
            setStatus("retrying");
            // A 429 (the API's stream caps) says how long to wait in Retry-After.
            await sleep(streamRetryDelayMs(attempts, response.headers.get("retry-after")));
            continue;
          }

          setStatus("connected");
          attempts = 0;

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!controller.signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;

            buffer += decoder.decode(chunk.value, { stream: true });
            const blocks = buffer.split("\n\n");
            buffer = blocks.pop() ?? "";

            for (const block of blocks) {
              if (isStale()) return;
              const parsed = parseSseEvent(block);
              if (!parsed) continue;
              setEvents((prev) =>
                currentTokenRef.current === token ? [parsed, ...prev].slice(0, MAX_EVENTS) : prev,
              );
            }
          }
        } catch {
          // transient stream interruption; retry while mounted
          attempts += 1;
          setStatus("retrying");
        }

        if (!controller.signal.aborted) {
          await sleep(nextRetryDelayMs(attempts));
        }
      }
    };

    void streamLoop();
    return () => controller.abort();
  }, [token, currentTokenRef]);

  return { events, status };
}
