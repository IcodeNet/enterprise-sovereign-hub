import type { FastifyInstance } from "fastify";
import { realtimeEventBus } from "../realtime/event-bus.js";
import {
  LIVE_STREAM_LIMITS,
  LiveStreamSlots,
  runLiveStream,
  type LiveStreamLimits,
} from "../realtime/live-stream.js";
import { authenticateRealtimeRequest } from "../auth/auth.js";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";

/**
 * The live-event stream for the developer view, with its limits (E11 item 6,
 * docs/industrialisation/19-e11-resilience-inventory.md; the numbers and their
 * reasons are in realtime/live-stream.ts). `limits` replaces any of them;
 * tests use it to make them small.
 */
export function registerRealtimeRoutes(
  app: FastifyInstance,
  allowedCorsOrigins: string[],
  limitOverrides: Partial<LiveStreamLimits> = {},
): void {
  const limits: LiveStreamLimits = { ...LIVE_STREAM_LIMITS, ...limitOverrides };
  const slots = new LiveStreamSlots(limits);
  /**
   * Open streams, ended when the server closes. A stream never ends by itself
   * before its maximum age, so without this a graceful stop
   * (shared/graceful-stop.ts) would wait for its whole time limit whenever a
   * developer view was open.
   */
  const openStreams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const end of openStreams) end();
  });
  app.get(
    "/v1/realtime/stream",
    { preHandler: authenticateRealtimeRequest },
    async (request, reply) => {
      const customerId = request.user.customerId;
      const slot = slots.take(customerId);
      if (slot !== "ok") {
        /*
         * Over a cap, the catalogue's `rate_limited` entry: 429 with
         * Retry-After. 429 ("too many requests") says the caller should come
         * back later, and the server is otherwise healthy. A 503 would read as
         * "the server is unwell" to a monitor, and the catalogue's only 503
         * entry that asks for a wait is `maintenance`, which would tell the
         * developer a planned outage is on. Both caps (this customer's and
         * everyone's) use it; the log says which one was reached.
         */
        request.log.warn(
          { customerId, cap: slot, open: slots.open() },
          "live-event stream refused: cap reached",
        );
        return reply
          .status(429)
          .header("retry-after", String(limits.refusalRetryAfterSeconds))
          .send(
            errorReplyBody(
              new TurnError("rate_limited", `live-event stream cap reached (${slot})`),
              request.id,
            ),
          );
      }

      const origin =
        typeof request.headers.origin === "string" ? request.headers.origin : undefined;
      if (origin !== undefined && allowedCorsOrigins.includes(origin)) {
        reply.raw.setHeader("Access-Control-Allow-Origin", origin);
        reply.raw.setHeader("Vary", "Origin");
      }

      reply.raw.setHeader("Content-Type", "text/event-stream");
      reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
      reply.raw.setHeader("Connection", "keep-alive");
      reply.raw.setHeader("X-Accel-Buffering", "no");
      reply.raw.flushHeaders?.();

      // Every way a stream ends (client close, maximum age, slow reader, server
      // stop) goes through runLiveStream's one `end`, which calls onEnd once:
      // the only place the slot is given back.
      let stream: ReturnType<typeof runLiveStream> | undefined;
      let ended = false;
      const endOnStop = (): void => stream?.end("server_stop");
      const endOnClose = (): void => stream?.end("client_closed");
      stream = runLiveStream({
        socket: reply.raw,
        customerId,
        limits,
        subscribe: (fn) => realtimeEventBus.subscribe(customerId, fn),
        onEnd: (reason) => {
          ended = true;
          openStreams.delete(endOnStop);
          request.raw.off("close", endOnClose);
          slots.release(customerId);
          if (reason !== "client_closed" && reason !== "server_stop") {
            request.log.info({ customerId, reason }, "live-event stream ended");
          }
        },
      });
      if (!ended) {
        openStreams.add(endOnStop);
        request.raw.on("close", endOnClose);
      }

      return reply;
    },
  );
}
