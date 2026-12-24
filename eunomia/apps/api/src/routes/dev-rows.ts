/**
 * Rows from played turns (docs/scenario-player-loop.md, step 7), developer
 * view only (404 wherever developer tools are off): a played turn becomes a
 * draft row of one of the installation's scored datasets, read from the
 * server's own record of the turn; a person activates drafts. A row made
 * from a seen turn is dev or regression, never held-out.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import type { ConversationStore } from "../conversation/store.js";
import { findTurnSeen } from "../dev/labels.js";
import { CLIENTS_DIR, installationId } from "../shared/installation-paths.js";
import {
  activateRow,
  addRowFromTurn,
  draftRows,
  recordToolChoices,
  RowRefusedError,
} from "../scoring/rows-from-turns.js";
import { GUARD_SCORERS, SCORERS } from "../scoring/registry.js";

const File = z.string().regex(/^[a-z0-9-]{1,80}\.jsonl$/);
const Passage = z.string().min(1).max(300);
const AddRow = z
  .object({
    traceId: z.string().min(1).max(100),
    file: File,
    split: z.enum(["dev", "regression"]),
    expected: z.union([
      z.object({ recordTool: z.string().max(80).nullable() }).strict(),
      z
        .object({
          requiredPassages: z.array(Passage).min(1).max(10),
          forbiddenPassages: z.array(Passage).max(10).optional(),
        })
        .strict(),
    ]),
    note: z.string().max(2000).default(""),
    addedBy: z.string().regex(/^[A-Za-z0-9._-]{1,60}$/),
  })
  .strict();
const Activate = z.object({ file: File, id: z.string().regex(/^[a-z0-9-]{1,120}$/) }).strict();

/** A refusal's status and reason; anything else is a fault and is thrown on. */
function refused(error: unknown) {
  if (error instanceof RowRefusedError) {
    return { status: error.status, body: { error: error.message } };
  }
  throw error;
}

export interface DevRowDeps {
  conversations: ConversationStore;
  clientsDir?: string;
  installation?: () => string;
  now?: () => string;
}

export function registerDevRowRoutes(app: FastifyInstance, enabled: boolean, deps: DevRowDeps) {
  const clientsDir = deps.clientsDir ?? CLIENTS_DIR;
  const installation = deps.installation ?? (() => installationId());
  const now = deps.now ?? (() => new Date().toISOString());
  const off = { error: "not found" };

  /** What a person picks from, and the drafts waiting to be activated, per scored dataset. */
  app.get("/v1/dev/rows", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const at = installation();
    const sets = [];
    for (const [scorer, spec] of Object.entries(SCORERS)) {
      // Red-team rows are written as attacks by a person, not made from a played turn.
      if ((GUARD_SCORERS as readonly string[]).includes(scorer)) continue;
      try {
        sets.push({
          file: spec.file,
          scorer,
          drafts: await draftRows(clientsDir, at, spec.file),
          ...(scorer === "record-turns" ? { recordTools: recordToolChoices(clientsDir, at) } : {}),
        });
      } catch (error) {
        if (!(error instanceof RowRefusedError && error.status === 404)) throw error;
      }
    }
    return { sets };
  });

  app.post("/v1/dev/rows", { preHandler: authenticateRequest }, async (request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const parsed = AddRow.safeParse(request.body);
    if (!parsed.success) {
      const heldOut = (request.body as { split?: unknown } | null)?.split === "held-out";
      return reply.status(400).send({
        error: heldOut
          ? "a row made from a turn someone has seen cannot be held-out"
          : "invalid request",
      });
    }
    const body = parsed.data;
    const customerId = request.user.customerId;
    const seen = await findTurnSeen(deps.conversations, customerId, body.traceId);
    if (!seen) return reply.status(404).send({ error: "turn not found for customer scope" });
    try {
      const added = await addRowFromTurn(clientsDir, installation(), seen, customerId, body, now());
      return reply.status(201).send({ added: true, id: added.id, status: "draft" });
    } catch (error) {
      const r = refused(error);
      return reply.status(r.status).send(r.body);
    }
  });

  app.post("/v1/dev/rows/activate", { preHandler: authenticateRequest }, async (request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const parsed = Activate.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid request" });
    try {
      await activateRow(clientsDir, installation(), parsed.data.file, parsed.data.id);
      return { activated: true };
    } catch (error) {
      const r = refused(error);
      return reply.status(r.status).send(r.body);
    }
  });
}
