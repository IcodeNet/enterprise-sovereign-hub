/**
 * Labelling a played turn (roadmap 15a), developer view only: off (404)
 * wherever developer tools are off. The browser sends only the trace id and
 * the person's verdict; what the customer was shown (question, reply, card)
 * is read from the server's own conversation store, so a label can never be
 * attached to words the turn did not have, and only the signed-in
 * customer's own turns can be labelled.
 */
import { relative } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import type { ConversationStore } from "../conversation/store.js";
import { findTurnSeen, LabelFileStore, labelledRow, readiness, VERDICTS } from "../dev/labels.js";
import { installationId } from "../shared/installation-paths.js";
import { loadQuestionLibrary, questionDirs } from "../dev/question-library.js";

const LabelBody = z
  .object({
    traceId: z.string().min(1).max(100),
    verdict: z.enum(VERDICTS),
    note: z.string().max(2000).default(""),
    expectedValue: z.string().max(200).optional(),
    labeller: z
      .string()
      .regex(/^[a-z0-9._-]{1,40}$/i)
      .default("developer"),
    set: z.string().max(120).optional(),
    scenarioId: z.string().max(120).optional(),
    experimentId: z.string().max(120).optional(),
  })
  .strict();

export interface DevLabelDeps {
  conversations: ConversationStore;
  labels?: LabelFileStore;
  installation?: () => string;
  now?: () => string;
  /** The question folders the readiness view counts (the Scenario Player's library). */
  questionDirs?: () => string[];
}

export function registerDevLabelRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: DevLabelDeps,
): void {
  const labels = deps.labels ?? new LabelFileStore();
  const installation = deps.installation ?? (() => installationId());
  const now = deps.now ?? (() => new Date().toISOString());

  /** How far the installation is through labelling (roadmap 15a, the readiness view). */
  app.get("/v1/dev/readiness", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send({ error: "not found" });
    const library = await loadQuestionLibrary((deps.questionDirs ?? (() => questionDirs()))());
    const sets = library.sets.map((set) => ({
      source: set.source,
      questions: set.scenarios.length,
    }));
    return { installation: installation(), ...readiness(sets, await labels.all(installation())) };
  });

  app.post("/v1/dev/labels", { preHandler: authenticateRequest }, async (request, reply) => {
    if (!enabled) return reply.status(404).send({ error: "not found" });
    const parsed = LabelBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid request" });
    const body = parsed.data;
    const customerId = request.user.customerId;
    const seen = await findTurnSeen(deps.conversations, customerId, body.traceId);
    if (!seen) return reply.status(404).send({ error: "turn not found for customer scope" });
    const id = installation();
    const row = labelledRow(seen, customerId, body, id, now());
    const saved = await labels.save(id, body.set, row);
    return reply.status(200).send({
      labelled: true,
      id: row.id,
      replaced: saved.replaced,
      // Relative to the repo's clients folder: the developer's own paths never leave the server.
      file: relative(labels.clientsDir, saved.path),
    });
  });
}
