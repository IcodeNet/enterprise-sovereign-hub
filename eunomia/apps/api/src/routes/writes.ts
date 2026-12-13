/**
 * The customer's half of a write (docs/platform-tools.md, Writes): the card
 * a turn showed is confirmed here, by the signed-in customer only, with the
 * account they chose on it. A chat message can never confirm one: "yes, do
 * it" in the chat is a new turn, not a press on the card.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import type { WriteService } from "../writes/service.js";
import { allowedOrRefused } from "../auth/permissions.js";

const Params = z.object({ writeId: z.string().uuid() });
const ConfirmBody = z.object({
  accountId: z.string().min(1).max(64),
  /** The part chosen, in pence; absent: the whole. */
  amountMinorUnits: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

export function registerWriteRoutes(app: FastifyInstance, writes: WriteService): void {
  app.post(
    "/v1/writes/:writeId/confirm",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!allowedOrRefused(request, reply, "write.confirm")) return reply;
      const params = Params.safeParse(request.params);
      const body = ConfirmBody.safeParse(request.body);
      if (!params.success || !body.success)
        return reply.status(400).send({ error: "invalid request" });

      const outcome = await writes.confirm({
        customerId: request.user.customerId,
        writeId: params.data.writeId,
        accountId: body.data.accountId,
        by: { customer: "signed_in" },
        ...(body.data.amountMinorUnits !== undefined
          ? { amountMinorUnits: body.data.amountMinorUnits }
          : {}),
      });
      switch (outcome.kind) {
        case "not_found":
          // Another customer's write reads as missing: its existence is not theirs to learn.
          return reply.status(404).send({ error: "request not found" });
        case "expired":
          return reply.status(410).send({
            error: "this card has expired; ask again to see your accounts as they are now",
            write: outcome.view,
          });
        case "not_offered":
          return reply.status(400).send({ error: "that account was not offered on this card" });
        case "amount_invalid":
          return reply.status(400).send({
            error: outcome.part
              ? "that amount is outside what the bank allows for this account"
              : "this account can only be given notice on as a whole",
            part: outcome.part,
          });
        case "other_request":
          return reply.status(409).send({
            error:
              "this request was already sent for another account or amount; only it can be tried again",
            write: outcome.view,
          });
        case "view":
          return reply.send(outcome.view);
      }
    },
  );

  app.get("/v1/writes/:writeId", { preHandler: authenticateRequest }, async (request, reply) => {
    const params = Params.safeParse(request.params);
    if (!params.success) return reply.status(400).send({ error: "invalid request" });
    const view = await writes.view(request.user.customerId, params.data.writeId, {
      customer: "signed_in",
    });
    if (!view) return reply.status(404).send({ error: "request not found" });
    return reply.send(view);
  });
}
