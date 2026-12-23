/**
 * Error analysis (docs/scenario-player-loop.md, step 9), developer view
 * only: off (404) wherever developer tools are off. Lists the labellers'
 * notes with the failure kind a person put each in, counts each kind, and
 * lets a person name a kind and put a note in it. Notes are read from the
 * installation's own label files; the browser sends only ids and names.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import {
  errorAnalysis,
  FailureKindExistsError,
  FailureKindStore,
  kindId,
  UnknownFailureKindError,
} from "../dev/failure-kinds.js";
import { LabelFileStore } from "../dev/labels.js";
import { installationId } from "../shared/installation-paths.js";

const Person = z
  .string()
  .regex(/^[a-z0-9._-]{1,40}$/i)
  .default("developer");

const NewKind = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(""),
    createdBy: Person,
  })
  .strict();

const Assign = z
  .object({
    labelId: z.string().min(1).max(200),
    kind: z
      .string()
      .regex(/^[a-z0-9-]{1,60}$/)
      .nullable(),
  })
  .strict();

export interface DevErrorAnalysisDeps {
  labels?: LabelFileStore;
  kinds?: FailureKindStore;
  installation?: () => string;
  now?: () => string;
}

export function registerDevErrorAnalysisRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: DevErrorAnalysisDeps = {},
): void {
  const labels = deps.labels ?? new LabelFileStore();
  const kinds = deps.kinds ?? new FailureKindStore();
  const installation = deps.installation ?? (() => installationId());
  const now = deps.now ?? (() => new Date().toISOString());
  const off = { error: "not found" };

  const read = async () =>
    errorAnalysis(await labels.all(installation()), await kinds.read(installation()));

  app.get("/v1/dev/error-analysis", { preHandler: authenticateRequest }, async (_r, reply) => {
    if (!enabled) return reply.status(404).send(off);
    return { installation: installation(), ...(await read()) };
  });

  app.post("/v1/dev/failure-kinds", { preHandler: authenticateRequest }, async (request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const body = NewKind.safeParse(request.body);
    if (!body.success) return reply.status(400).send({ error: "invalid request" });
    try {
      const kind = await kinds.create(installation(), {
        id: kindId(body.data.name),
        name: body.data.name,
        description: body.data.description,
        createdBy: body.data.createdBy,
        createdAt: now(),
      });
      return reply.status(201).send(kind);
    } catch (error) {
      if (error instanceof FailureKindExistsError) {
        return reply.status(409).send({ error: "a failure kind with that name exists" });
      }
      throw error;
    }
  });

  app.post(
    "/v1/dev/failure-kinds/assign",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send(off);
      const body = Assign.safeParse(request.body);
      if (!body.success) return reply.status(400).send({ error: "invalid request" });
      // Only a note the analysis lists can be put in a kind: never an id the files do not hold.
      const listed = (await read()).notes.some((note) => note.labelId === body.data.labelId);
      if (!listed) return reply.status(404).send({ error: "no such note" });
      try {
        await kinds.assign(installation(), body.data.labelId, body.data.kind);
      } catch (error) {
        if (error instanceof UnknownFailureKindError) {
          return reply.status(404).send({ error: "no such failure kind" });
        }
        throw error;
      }
      return read();
    },
  );
}
