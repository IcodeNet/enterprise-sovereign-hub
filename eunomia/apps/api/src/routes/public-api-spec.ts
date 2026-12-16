/**
 * The published specification, built from the same schemas the routes
 * validate with, so it cannot drift from the code. Regenerate with
 * `pnpm --filter @eunomia/api public-openapi`; a test fails if the committed
 * file is stale or a route is missing from it.
 */
import { z } from "zod";
import { PUBLIC_ROUTES, PublicErrorBody } from "./public-api-schemas.js";

const schemaOf = (schema: z.ZodType) => {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
};

/**
 * The failure reply's words. Retry-After is described here, not as a response
 * header object, because the v1 compatibility check (scripts/check-api-compat.mjs)
 * reads only a response's description and content.
 */
const FAILURE_DESCRIPTION =
  'Any failure, in one shape. When the API knows how long to wait, the reply also has a Retry-After header, in whole seconds: the 409 "That message is being answered.", a 429 for a key or customer over its limit, and the 503s that ask you to try again shortly.';

const json = (schema: z.ZodType) => ({ "application/json": { schema: schemaOf(schema) } });

export function publicOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of PUBLIC_ROUTES) {
    paths[route.path] ??= {};
    const parameters: Array<Record<string, unknown>> = route.path.includes("{id}")
      ? [{ name: "id", in: "path", required: true, schema: { type: "string" } }]
      : [];
    if ("query" in route) {
      for (const [name, field] of Object.entries(route.query.shape)) {
        parameters.push({
          name,
          in: "query",
          required: !field.safeParse(undefined).success,
          schema: schemaOf(field),
        });
      }
    }
    paths[route.path]![route.method] = {
      summary: route.summary,
      security: [{ platformKey: [] }],
      parameters,
      ...("body" in route ? { requestBody: { required: true, content: json(route.body) } } : {}),
      responses: {
        [route.success]: { description: "Success", content: json(route.response) },
        default: { description: FAILURE_DESCRIPTION, content: json(PublicErrorBody) },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Agent public API",
      version: "1.0.0",
      description:
        "See docs/public-api.md. New fields may appear at any time; ignore what you do not know. Every platform key belongs to one partner, and a conversation can be reached only by keys of the partner that started it: any other partner's conversation answers 404 not_found, the same as an id never used, and starting a conversation under an id another partner already uses answers 409 already_exists. A partner may also name only customers it has been allowed to act for (platform-key grant-customer; issue #49, https://github.com/IcodeNet/enterprise-sovereign-hub/issues/49): any other customer_id answers 404 not_found, the same whether the customer belongs to another partner or to nobody, and a conversation whose customer's grant was revoked reads as missing from the next request. A customer_id is compared exactly as sent and may not contain a NUL character (400). A write card belongs to the partner whose conversation showed it (issue #47, https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47): GET /writes/{id} and POST /writes/{id}/confirm answer 404 not_found, the same as a write id never used, for another partner's write and for one shown in the customer's own web chat, so one customer id may be granted to several partners.",
    },
    components: { securitySchemes: { platformKey: { type: "http", scheme: "bearer" } } },
    paths,
  };
}
