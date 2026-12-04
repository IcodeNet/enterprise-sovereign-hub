/**
 * POST /v1/alerts/langfuse: Langfuse's alert webhook (an automation with the
 * Alert event source and a Webhook action). Fails closed: without a
 * configured secret the route refuses every request and changes nothing; a
 * missing or wrong signature is refused; only a verified event changes what
 * Eunomia does. Langfuse retries a failed delivery and turns the automation
 * off after 5 failures in a row, so a valid but unknown event still gets 200.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { verifyLangfuseSignature, type AlertGuard } from "../alerts/alert-guard.js";

const AlertEventSchema = z.object({
  id: z.string().min(1),
  type: z.string(),
  payload: z.object({
    monitorId: z.string().min(1),
    severity: z.enum(["UNKNOWN", "OK", "WARNING", "ALERT", "NO_DATA", "PAUSED"]),
    message: z.object({ title: z.string().optional(), body: z.string().optional() }).optional(),
    permalink: z.string().optional(),
  }),
});

export function registerAlertRoutes(
  app: FastifyInstance,
  options: { guard: AlertGuard; secret: string | undefined },
): void {
  // Scoped, so only this route keeps the raw body the signature is computed over.
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
      done(null, body);
    });

    scope.post("/v1/alerts/langfuse", async (request, reply) => {
      if (!options.secret) {
        return reply.status(503).send({ error: "alert webhook not configured" });
      }
      const raw = typeof request.body === "string" ? request.body : "";
      const signature = request.headers["x-langfuse-signature"];
      if (
        typeof signature !== "string" ||
        !verifyLangfuseSignature(raw, signature, options.secret)
      ) {
        request.log.warn(
          { errorClass: "alert_signature_invalid" },
          "alert webhook refused: bad signature",
        );
        return reply.status(401).send({ error: "invalid signature" });
      }
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return reply.status(400).send({ error: "body is not JSON" });
      }
      const event = AlertEventSchema.safeParse(json);
      if (!event.success || event.data.type !== "monitor-alert") {
        // Signed by Langfuse but not an alert we act on: acknowledged, so the automation stays on.
        request.log.warn(
          { type: (json as { type?: unknown })?.type },
          "alert webhook: event ignored",
        );
        return reply.status(200).send({ applied: false });
      }
      const applied = options.guard.receive(event.data);
      return reply.status(200).send({ applied });
    });
  });
}
