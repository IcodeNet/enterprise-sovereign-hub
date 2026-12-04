import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import type { TraceService } from "../trace/service.js";

const TraceParams = z.object({ traceId: z.string().uuid() });

export function registerTraceRoutes(app: FastifyInstance, traceService: TraceService): void {
  app.get("/v1/traces/:traceId", { preHandler: authenticateRequest }, async (request, reply) => {
    const params = TraceParams.safeParse(request.params);
    if (params.success === false) {
      return reply.status(400).send({ error: "invalid trace id" });
    }

    const record = await traceService.getForUser(params.data.traceId, request.user);
    if (record === null) {
      return reply.status(404).send({ error: "trace not found for customer scope" });
    }

    return reply.send({ trace: record });
  });
}
