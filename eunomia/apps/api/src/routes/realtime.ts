import type { FastifyInstance } from "fastify";
import { realtimeEventBus, type RealtimeEvent } from "../realtime/event-bus.js";
import { authenticateRealtimeRequest } from "../auth/auth.js";

function writeSse(reply: { raw: NodeJS.WritableStream }, event: RealtimeEvent): void {
  reply.raw.write(`event: eunomia\n`);
  reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function registerRealtimeRoutes(app: FastifyInstance, allowedCorsOrigins: string[]): void {
  /**
   * Open streams, ended when the server closes. A stream never ends by itself,
   * so without this a graceful stop (shared/graceful-stop.ts) would wait for
   * its whole time limit whenever a developer view was open.
   */
  const openStreams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const end of openStreams) end();
  });
  app.get(
    "/v1/realtime/stream",
    { preHandler: authenticateRealtimeRequest },
    async (request, reply) => {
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

      const customerId = request.user.customerId;
      writeSse(reply, {
        type: "connected",
        customerId,
        timestamp: new Date().toISOString(),
        message: "realtime stream connected",
      });

      const unsubscribe = realtimeEventBus.subscribe(customerId, (event) => {
        writeSse(reply, event);
      });

      const keepAlive = setInterval(() => {
        writeSse(reply, {
          type: "ping",
          customerId,
          timestamp: new Date().toISOString(),
          message: "ping",
        });
      }, 15000);

      const end = (): void => {
        openStreams.delete(end);
        clearInterval(keepAlive);
        unsubscribe();
        reply.raw.end();
      };
      openStreams.add(end);
      request.raw.on("close", end);

      return reply;
    },
  );
}
