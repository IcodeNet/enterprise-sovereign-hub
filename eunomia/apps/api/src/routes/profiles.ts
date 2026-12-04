/**
 * The people the page can show. Where developer tools are off, only the
 * signed-in person's own row, by the customer id in their token: an address
 * is personal data, so nobody can read another person's. With developer
 * tools on, every test person, for the picker. Rows that are real data must
 * never be served to a deployment with developer tools on.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import { installationProfiles } from "../domain/profiles.js";

export function registerProfileRoutes(
  app: FastifyInstance,
  devTools: boolean,
  env: NodeJS.ProcessEnv = process.env,
): void {
  app.get("/v1/profiles", { preHandler: authenticateRequest }, async (request) => {
    const { label, people } = installationProfiles(env);
    return {
      label,
      people: devTools
        ? people
        : people.filter((person) => person.customerId === request.user.customerId),
    };
  });
}
