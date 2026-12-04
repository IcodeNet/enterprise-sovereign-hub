/**
 * The Scenario Player's question library (owner ask 2026-11-04), for the
 * developer view only: the question sets of the installation and its domain
 * (owner, 2026-11-08), and any local folders named in
 * EUNOMIA_EXTRA_QUESTION_DIRS. Off (404) wherever developer
 * tools are off, so production never serves it. Folder paths on the
 * developer's machine are never sent; a set says only whether it is the
 * repo's own or a local one.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import {
  inRepo,
  loadQuestionLibrary,
  questionDirs,
  questionPlaceholders,
} from "../dev/question-library.js";

/** Sets that try to make Eunomia misbehave; everything else is a customer's ordinary question. */
const RED_TEAM_SETS = /adversarial|injection|pii|compliance/i;

export interface QuestionSetView {
  source: string;
  origin: "repo" | "local";
  team: "red" | "green";
  scenarios: Array<{ id: string; turns: string[]; token?: string }>;
}

export function registerDevQuestionRoutes(
  app: FastifyInstance,
  enabled: boolean,
  dirs: () => string[] = () => questionDirs(),
): void {
  app.get("/v1/dev/questions", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send({ error: "not found" });
    const library = await loadQuestionLibrary(dirs());
    const sets: QuestionSetView[] = library.sets.map((set) => ({
      source: set.source,
      // Any folder in this repository is its own (a domain's, an installation's); "local" is the developer's.
      origin: inRepo(set.folder) ? "repo" : "local",
      team: RED_TEAM_SETS.test(set.source) ? "red" : "green",
      scenarios: set.scenarios,
    }));
    return {
      sets,
      unreadableFolders: library.unreadable.length,
      placeholders: questionPlaceholders(),
    };
  });
}
