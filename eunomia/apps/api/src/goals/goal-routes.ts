/**
 * The signed-in customer's own goal (owner decisions 2026-11-04):
 * GET reads the goal in force and its history, PUT sets a new version from
 * the goal card, DELETE withdraws it. Scoped by sign-in: there is no
 * customer id in the path, so nobody can read or change another's goal.
 *
 * Savings code (moved from routes/goal.ts in E01 PR 6): the server adds these
 * routes through the goals feature hook (domain/goals-feature.ts), and passes
 * in its sign-in check, so this file does not load the core's auth module.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { ACCESS_NEEDS, GOAL_PURPOSES, RISK_PROFILES, type GoalStore } from "./goal-store.js";

const GoalBody = z
  .object({
    purpose: z.enum(GOAL_PURPOSES),
    note: z.string().trim().min(1).max(200).optional(),
    targetMinorUnits: z.number().int().positive().max(100_000_000_00),
    targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    accessNeed: z.enum(ACCESS_NEEDS),
    riskProfile: z.enum(RISK_PROFILES),
    includeIsa: z.boolean(),
    source: z.enum(["stated", "confirmed"]),
    fromTraceId: z.string().uuid().optional(),
  })
  .refine((body) => !Number.isNaN(Date.parse(body.targetDate)), { path: ["targetDate"] })
  // A confirmed suggestion must name the turn that suggested it, for the audit.
  .refine((body) => body.source === "stated" || body.fromTraceId !== undefined, {
    path: ["fromTraceId"],
  });

export function registerGoalRoutes(
  app: FastifyInstance,
  goals: GoalStore,
  authenticateRequest: preHandlerHookHandler,
  now: () => Date = () => new Date(),
): void {
  app.get("/v1/goal", { preHandler: authenticateRequest }, async (request) => {
    const customerId = request.user.customerId;
    return { goal: await goals.current(customerId), history: await goals.history(customerId) };
  });

  app.put("/v1/goal", { preHandler: authenticateRequest }, async (request, reply) => {
    const parsed = GoalBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid goal" });
    if (parsed.data.targetDate <= now().toISOString().slice(0, 10)) {
      return reply.status(400).send({ error: "the target date must be in the future" });
    }
    const goal = await goals.set(
      request.user.customerId,
      parsed.data,
      now().toISOString(),
      randomUUID(),
    );
    return reply.status(200).send({ goal });
  });

  app.delete("/v1/goal", { preHandler: authenticateRequest }, async (request) => {
    const withdrawn = await goals.withdraw(request.user.customerId, now().toISOString());
    return { withdrawn };
  });
}
