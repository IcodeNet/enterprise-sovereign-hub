/**
 * Renders the partner API reference (docs/public-api-reference.md) from the
 * code itself, so it cannot drift from what the API does:
 *
 * - routes, fields and their explanations: the generated specification
 *   (publicOpenApi, from the routes' own zod schemas and their .describe()
 *   words); a field with no words is an error, not a blank cell;
 * - the key scope each route asks for: the routes registered on a Fastify
 *   instance, read back from their platform-key check (platformKeyScopeOf);
 * - the errors: every sendPublicError call in the public routes and the key
 *   check, read from their source, and the error catalogue's classes;
 * - the examples: ROUTE_EXAMPLES, parsed with each route's schemas.
 *
 * `pnpm --filter @eunomia/api public-api-reference` writes the file and
 * `--check` fails when the committed one is out of date
 * (src/scripts/public-api-reference.ts; doc 22, item 8).
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import Fastify from "fastify";
import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import { ERROR_CATALOGUE } from "../errors/catalogue.js";
import { platformKeyScopeOf } from "../platform/authenticate.js";
import { CODE_FOR_CLASS } from "../platform/errors.js";
import { KEY_SCOPES } from "../platform/keys.js";
import { ROUTE_EXAMPLES } from "./public-api-examples.js";
import { registerPublicApiRoutes, type PublicApiDeps } from "./public-api.js";
import { PUBLIC_ROUTES } from "./public-api-schemas.js";
import { publicOpenApi } from "./public-api-spec.js";

const EUNOMIA = resolve(import.meta.dirname, "../../../..");

/**
 * Where the public API's error replies are made; each sendPublicError call is
 * read from its source. An error sent any other way (reply.status().send()
 * directly) is not seen here: keep public error replies on sendPublicError.
 * A test fails if a file outside this list calls sendPublicError.
 */
export const ERROR_SOURCES = [
  "apps/api/src/platform/authenticate.ts",
  "apps/api/src/routes/public-api.ts",
];

/** What each platform-key scope is for (platform/keys.ts, KEY_SCOPES). */
export const SCOPE_MEANINGS: Record<string, string> = {
  runtime: "for a partner's server running conversations; every route on this page needs it.",
  config: "for setting up; no route on this page accepts it.",
};

/** What each error code means to a partner and what to do about it. */
export const CODE_MEANINGS: Record<string, string> = {
  invalid_argument:
    "The request is malformed or breaks a rule (a field missing or too long, an option the card did not offer). Fix the request; sending it again unchanged fails again.",
  unauthenticated:
    "No platform key was sent, or the key is unknown, expired or revoked. Send a live key in the Authorization header.",
  permission_denied:
    "The key is live but its scope is wrong for this route. Use a key with the scope the route names.",
  not_found:
    "No such conversation, write, customer or route for your partner. Another partner's conversation, a customer you are not allowed to act for and an id never used all answer the same.",
  already_exists:
    "The id is in use for something else (another customer's conversation, a message with another body), or the same message is still being answered: then wait for Retry-After and send it again with the same id.",
  failed_precondition:
    "The request is valid but the thing is in the wrong state: the conversation has finished or is with a person, the card has expired, or the write was sent for another choice.",
  resource_exhausted:
    "Too many requests: your key, or the customer, is over its limit. Wait for Retry-After seconds.",
  unavailable:
    'The service cannot do this right now (a store cannot be reached, maintenance, a server without its lock). Try again, after Retry-After when it is given. Usually nothing was done, but not always: when a message\'s turn could not be recorded ("The turn could not be recorded."), a handover to a person that the turn opened may already exist, and a retry runs the turn again.',
  deadline_exceeded: "The turn took too long and was stopped. Nothing was changed; try again.",
  internal:
    "Something failed on the service's side. You may try again (details.retryable says so); if it keeps failing, quote the trace id to support.",
};

/** The catalogue's retry words, in plain English. */
const RETRY_WORDS: Record<string, string> = {
  no: "No",
  now: "Yes, now",
  after_wait: "Yes, after Retry-After",
  not_applicable: "Not applicable",
};

type JsonSchema = Record<string, unknown> & {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: unknown[];
};

export interface ErrorSite {
  status: number;
  code: string;
  messages: string[];
  where: string;
}

/** Splits a call's arguments at top-level commas, keeping strings and brackets whole. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | null = null;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote) {
      current += char;
      if (char === "\\") {
        current += source[++index];
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      current += char;
    } else if ("([{".includes(char)) {
      depth += 1;
      if (depth > 1) current += char;
    } else if (")]}".includes(char)) {
      depth -= 1;
      if (depth === 0) {
        args.push(current.trim());
        return args;
      }
      current += char;
    } else if (char === "," && depth === 1) {
      args.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  throw new Error("An unclosed sendPublicError call.");
}

/** Where a ternary's `?` is, outside strings (not `?.` or `??`); -1 when there is none. */
function ternaryAt(argument: string): number {
  let quote: string | null = null;
  for (let index = 0; index < argument.length; index += 1) {
    const char = argument[index]!;
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "?") {
      const next = argument[index + 1];
      if (next === "?") index += 1;
      else if (next !== ".") return index;
    }
  }
  return -1;
}

/** The string literals in an argument: one, or two for a `cond ? "a" : "b"`. */
function literals(argument: string): string[] {
  // A `condition ? "a" : "b"`: the condition's own strings are not words shown.
  const words = argument.slice(ternaryAt(argument) + 1);
  const found = [...words.matchAll(/"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((match) =>
    match[1] !== undefined
      ? (JSON.parse(`"${match[1]}"`) as string)
      : match[2]!.replace(/\$\{\s*([^}]+?)\s*\}/g, "{$1}"),
  );
  return found;
}

/**
 * The source with its comments blanked out (newlines kept, so line numbers
 * stay right), so a commented-out call is not read as a reply and an
 * apostrophe in a comment does not look like the start of a string.
 */
export function withoutComments(source: string): string {
  let out = "";
  let quote: string | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote) {
      out += char;
      if (char === "\\") out += source[++index] ?? "";
      else if (char === quote) quote = null;
    } else if (char === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      out += "\n";
    } else if (char === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += source.slice(index, stop).replace(/[^\n]/g, " ");
      index = stop - 1;
    } else {
      if (char === '"' || char === "'" || char === "`") quote = char;
      out += char;
    }
  }
  return out;
}

/** Whether an argument joins strings with `+` outside them (words the reader would split). */
function concatenates(argument: string): boolean {
  let quote: string | null = null;
  for (let index = 0; index < argument.length; index += 1) {
    const char = argument[index]!;
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "+") {
      return true;
    }
  }
  return false;
}

/** Every sendPublicError call in a source file, with its status, code and words. */
export function errorSitesIn(text: string, file: string): ErrorSite[] {
  const source = withoutComments(text);
  const sites: ErrorSite[] = [];
  for (const match of source.matchAll(/sendPublicError\(/g)) {
    const at = match.index;
    if (/function\s+$/.test(source.slice(Math.max(0, at - 20), at))) continue;
    const line = source.slice(0, at).split("\n").length;
    const where = `${file}:${line}`;
    const [, status, code, message] = callArguments(source, at + "sendPublicError".length);
    const codes = code ? literals(code) : [];
    const messages = message ? literals(message) : [];
    if (
      !status ||
      !/^\d{3}$/.test(status) ||
      codes.length !== 1 ||
      messages.length === 0 ||
      concatenates(message!)
    ) {
      throw new Error(
        `${where}: a sendPublicError call the reference cannot read; give it a number status, a quoted code and quoted words (no + between strings).`,
      );
    }
    sites.push({ status: Number(status), code: codes[0]!, messages, where });
  }
  return sites;
}

/**
 * The write routes' id rule, read from routes/public-api.ts (`const UUID = /.../`),
 * so the examples are checked against the rule the routes apply.
 */
export function writeIdRule(source: string): RegExp {
  const found = /const UUID = \/(.+)\/([a-z]*);/.exec(source);
  if (!found)
    throw new Error("routes/public-api.ts: no `const UUID = /.../` to check write ids with.");
  return new RegExp(found[1]!, found[2]);
}

/** Every write id in an example (write_id fields and /public/v1/writes/{id} paths). */
export function exampleWriteIds(call: string, ...values: unknown[]): string[] {
  const ids: string[] = [];
  const path = /^\/public\/v1\/writes\/([^/?]+)/.exec(call);
  if (path) ids.push(decodeURIComponent(path[1]!));
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        if (key === "write_id" && typeof inner === "string") ids.push(inner);
        walk(inner);
      }
    }
  };
  values.forEach(walk);
  return ids;
}

/** The key scope and body limit each public route is registered with. */
async function registeredRoutes() {
  const app = Fastify();
  const routes = new Map<string, { scope: string | undefined; bodyLimit: number | undefined }>();
  app.addHook("onRoute", (route) => {
    const steps = [route.preHandler ?? []].flat();
    const scope = steps.map(platformKeyScopeOf).find(Boolean);
    for (const method of [route.method].flat()) {
      if (method === "HEAD") continue;
      routes.set(`${method} ${route.url.replace(":id", "{id}")}`, {
        scope,
        bodyLimit: route.bodyLimit,
      });
    }
  });
  registerPublicApiRoutes(app, { keys: {}, publicConversations: {} } as unknown as PublicApiDeps);
  await app.ready();
  await app.close();
  return routes;
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
const code = (text: string) => `\`${text}\``;

/** A schema's type in words, with its limits. */
function typeWords(schema: JsonSchema): string {
  if (schema.anyOf) return schema.anyOf.map(typeWords).join(" or ");
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => typeWords({ ...schema, type })).join(" or ");
  }
  if (schema.enum) return `one of ${schema.enum.map((v) => code(String(v))).join(", ")}`;
  const limits: string[] = [];
  const min = schema["minLength"];
  const max = schema["maxLength"];
  if (typeof min === "number" && typeof max === "number")
    limits.push(`${min} to ${max} characters`);
  else if (typeof max === "number") limits.push(`up to ${max} characters`);
  if (schema["exclusiveMinimum"] === 0) limits.push("above 0");
  switch (schema.type) {
    case "string":
      return ["string", ...limits].join(", ");
    case "integer":
      return ["whole number", ...limits].join(", ");
    case "number":
      return ["number", ...limits].join(", ");
    case "boolean":
      return "true or false";
    case "null":
      return "null";
    case "array":
      return "list";
    case "object":
      return "object";
    default:
      return "any JSON value";
  }
}

/** The object part of a schema that may be `object or null`, else undefined. */
function objectPart(schema: JsonSchema): JsonSchema | undefined {
  if (schema.type === "object" && schema.properties) return schema;
  if (schema.anyOf) return schema.anyOf.map(objectPart).find(Boolean);
  if (schema.type === "array" && schema.items) return objectPart(schema.items);
  return undefined;
}

/** One table row per field, nested fields under dotted names (`options[].part`). */
function fieldRows(schema: JsonSchema, where: string, prefix = ""): string[] {
  const required = new Set(schema.required ?? []);
  const rows: string[] = [];
  for (const [name, field] of Object.entries(schema.properties ?? {})) {
    const path = `${prefix}${name}`;
    if (!field.description) {
      throw new Error(`${where}: ${path} has no explanation; add .describe() to its schema.`);
    }
    rows.push(
      `| ${code(path)} | ${cell(typeWords(field))} | ${required.has(name) ? "Yes" : "No"} | ${cell(field.description)} |`,
    );
    const inner = objectPart(field);
    if (inner)
      rows.push(...fieldRows(inner, where, `${path}${field.type === "array" ? "[]" : ""}.`));
  }
  return rows;
}

function fieldTable(schema: JsonSchema, where: string, requiredHeading = "Required"): string[] {
  return [
    `| Field | Type | ${requiredHeading} | Explanation |`,
    "| --- | --- | --- | --- |",
    ...fieldRows(schema, where),
  ];
}

const json = (value: unknown) => ["```json", JSON.stringify(value, null, 2), "```"];

/** Fails when an example does not fit its schema or has a field the schema drops. */
function checkExample(schema: z.ZodType, value: unknown, where: string) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${where}: the example does not fit the schema: ${parsed.error.message}`);
  }
  if (!isDeepStrictEqual(parsed.data, value)) {
    throw new Error(`${where}: the example has a field the schema does not know.`);
  }
}

const anchor = (method: string, path: string) =>
  `${method} ${path}`
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replace(/ /g, "-");

export async function renderPublicApiReference(): Promise<string> {
  const spec = publicOpenApi();
  const registered = await registeredRoutes();
  const uuid = writeIdRule(
    readFileSync(resolve(EUNOMIA, "apps/api/src/routes/public-api.ts"), "utf8"),
  );
  const sites = ERROR_SOURCES.flatMap((file) =>
    errorSitesIn(readFileSync(resolve(EUNOMIA, file), "utf8"), file),
  );
  const out: string[] = [
    "# Partner API reference (`/public/v1`)",
    "",
    "<!-- GENERATED by `pnpm --filter @eunomia/api public-api-reference` from the API's own code. Do not edit by hand. -->",
    "",
    "> **Generated, do not edit.** This page is made from the API's code: the routes' schemas (through the",
    "> [OpenAPI specification](public-api.openapi.json), the standard machine-readable description of the API),",
    "> the key check each route is registered with, the places that send each error reply, and the error catalogue.",
    "> Change the code, then run `pnpm --filter @eunomia/api public-api-reference` in `eunomia/`.",
    '> A test and a step of "Eunomia checks" fail when this page is out of date.',
    `> Why the API is shaped this way: [\`docs/public-api.md\`](public-api.md). Specification version: ${code(spec.info.version)}.`,
    "",
    "The partner API lets your server run conversations between your customers and the agent: start a",
    "conversation, send each customer message and get the agent's reply in the response, hand the",
    "conversation to a person, finish it, and relay a customer's press on a confirmation card (a **write**:",
    "a change on the customer's account, such as giving notice).",
    "",
    "## Signing in",
    "",
    "Every call sends a **platform key** (a secret made for you by the operator with the `platform-key create`",
    "command, shown once) as a bearer token: `Authorization: Bearer <platform key>`. A key belongs to one partner",
    "and reaches only that partner's conversations and the customers it has been allowed to act for (the",
    "operator's `platform-key grant-customer` command). A key has a **scope**, the kind of call it may make;",
    "every route below names the scope it needs, and a key of another scope is refused with 403:",
    "",
    ...KEY_SCOPES.map((scope) => {
      const meaning = SCOPE_MEANINGS[scope];
      if (!meaning) throw new Error(`Key scope ${scope} has no explanation in SCOPE_MEANINGS.`);
      return `- ${code(scope)}: ${meaning}`;
    }),
    "",
    "## Retries",
    "",
    "You name conversations and messages with your own ids, so a retry is safe: starting a conversation",
    "again with the same id returns it, and sending a message again with the same id returns the stored reply",
    "with the header `idempotent-replayed: true` (the turn does not run twice). That holds once a reply has been",
    'stored: after an error that frees the message id (for example `503 unavailable`, "The turn could not be',
    'recorded."), sending it again runs the turn again. Confirming a write twice sends nothing more.',
    "",
    "## Routes",
    "",
    "| Method and path | Key scope | Success | What it does |",
    "| --- | --- | --- | --- |",
  ];
  const sections: string[] = [];
  for (const route of PUBLIC_ROUTES) {
    const method = route.method.toUpperCase();
    const key = `${method} ${route.path}` as const;
    const operation = (spec.paths[route.path] as Record<string, Record<string, unknown>>)[
      route.method
    ]!;
    const found = registered.get(key);
    if (!found?.scope) throw new Error(`${key}: not registered with a platform-key check.`);
    out.push(
      `| [${code(key)}](#${anchor(method, route.path)}) | ${code(found.scope)} | ${route.success} | ${cell(route.summary)} |`,
    );
    const example = ROUTE_EXAMPLES[key];
    if (!example) throw new Error(`${key}: no example in public-api-examples.ts.`);
    const body = "body" in route ? route.body : undefined;
    if (body) checkExample(body, example.body, `${key} request`);
    else if (example.body !== undefined) throw new Error(`${key}: an example body for no body.`);
    checkExample(route.response, example.response, `${key} response`);
    for (const id of exampleWriteIds(example.call, example.body, example.response)) {
      if (!uuid.test(id)) {
        throw new Error(
          `${key}: the example's write id ${id} is not a UUID; the API refuses it with 400.`,
        );
      }
    }

    sections.push(`### ${code(key)}`, "", `${route.summary}.`, "");
    sections.push(
      `- **Signing in:** a platform key with the ${code(found.scope)} scope.`,
      `- **Success:** HTTP ${route.success}${route.success === "201" ? " (200 when the same id returns a conversation already started)" : ""}.`,
    );
    if (body && found.bodyLimit) {
      sections.push(
        `- **Largest request:** ${found.bodyLimit / 1024} KB; a larger body is refused with 400 \`invalid_argument\`.`,
      );
    }
    sections.push("");
    const parameters = operation["parameters"] as Array<{
      name: string;
      in: string;
      required: boolean;
      schema: JsonSchema;
    }>;
    if (parameters.length > 0) {
      sections.push(
        "**Parameters**",
        "",
        "| Name | In | Required | Explanation |",
        "| --- | --- | --- | --- |",
      );
      for (const parameter of parameters) {
        const words =
          parameter.in === "path"
            ? route.path.startsWith("/public/v1/writes")
              ? "The id in the path: the write's id, a UUID, as given in write_request.write_id. Any other form is refused with 400."
              : "The id in the path: your id for the conversation."
            : (parameter.schema.description ?? "");
        if (!words) throw new Error(`${key}: parameter ${parameter.name} has no explanation.`);
        sections.push(
          `| ${code(parameter.name)} | ${parameter.in} | ${parameter.required ? "Yes" : "No"} | ${cell(words)} |`,
        );
      }
      sections.push("");
    }
    const requestBody = operation["requestBody"] as
      | { content: Record<string, { schema: JsonSchema }> }
      | undefined;
    if (requestBody) {
      sections.push(
        "**Request body** (JSON; a field not listed here is refused)",
        "",
        ...fieldTable(requestBody.content["application/json"]!.schema, `${key} request`),
        "",
      );
    }
    const responses = operation["responses"] as Record<
      string,
      { content: Record<string, { schema: JsonSchema }> }
    >;
    sections.push(
      `**Response ${route.success}** (JSON; new fields may appear, ignore what you do not know)`,
      "",
      ...fieldTable(
        responses[route.success]!.content["application/json"]!.schema,
        `${key} response`,
        "Always there",
      ),
      "",
      "**Example**",
      "",
      "```http",
      `${method} ${example.call}`,
      "Authorization: Bearer <platform key>",
      ...(example.body !== undefined
        ? ["Content-Type: application/json", "", JSON.stringify(example.body, null, 2)]
        : []),
      "```",
      "",
      `Response ${route.success}:`,
      "",
      ...json(example.response),
      "",
      "Failures: see [Errors](#errors).",
      "",
    );
  }
  const routeKeys = new Set(PUBLIC_ROUTES.map((r) => `${r.method.toUpperCase()} ${r.path}`));
  for (const key of Object.keys(ROUTE_EXAMPLES)) {
    if (!routeKeys.has(key)) throw new Error(`An example for ${key}, which is not a public route.`);
  }
  out.push("", "## Each route", "", ...sections);

  const failure = (
    (spec.paths["/public/v1/conversations"] as Record<string, Record<string, unknown>>)["post"]![
      "responses"
    ] as Record<string, { description: string; content: Record<string, { schema: JsonSchema }> }>
  )["default"]!;
  out.push(
    "## Errors",
    "",
    "Every reply that is not a success (any status other than 2xx) has one shape:",
    "",
    ...fieldTable(failure.content["application/json"]!.schema, "error body", "Always there"),
    "",
    cell(failure.description),
    "",
    "A refusal is not an error: a blocked message is a 200 with the agent's reply and an `outcome`, so",
    "retrying on errors never resends a refused message.",
    "",
    "### Error codes",
    "",
    "| Code | HTTP status | Meaning and what to do |",
    "| --- | --- | --- |",
  );
  const codes = new Map<string, Set<number>>();
  const add = (name: string, status: number) => {
    if (!codes.has(name)) codes.set(name, new Set());
    codes.get(name)!.add(status);
  };
  for (const site of sites) add(site.code, site.status);
  for (const [errorClass, entry] of Object.entries(ERROR_CATALOGUE)) {
    if (entry.httpStatus >= 400)
      add(CODE_FOR_CLASS[errorClass as keyof typeof CODE_FOR_CLASS], entry.httpStatus);
  }
  for (const known of Object.keys(CODE_MEANINGS)) {
    if (!codes.has(known)) throw new Error(`CODE_MEANINGS explains ${known}, which nothing sends.`);
  }
  for (const [name, statuses] of [...codes].sort(([a], [b]) => a.localeCompare(b))) {
    const meaning = CODE_MEANINGS[name];
    if (!meaning) throw new Error(`Error code ${name} has no explanation in CODE_MEANINGS.`);
    out.push(`| ${code(name)} | ${[...statuses].sort().join(", ")} | ${cell(meaning)} |`);
  }
  out.push(
    "",
    "### Replies the routes and the key check send",
    "",
    "Each row is one place in the code that sends an error reply; `message` is the words shown.",
    "",
    "| HTTP status | Code | `message` | Sent from |",
    "| --- | --- | --- | --- |",
  );
  const sorted = [...sites].sort(
    (a, b) =>
      a.status - b.status ||
      a.code.localeCompare(b.code) ||
      a.where.localeCompare(b.where, "en", { numeric: true }),
  );
  // No line numbers, so an edit elsewhere in a file does not make this page stale.
  const rows = new Set<string>();
  for (const site of sorted) {
    const file = site.where.replace(/:\d+$/, "");
    const link = relative(resolve(EUNOMIA, "docs"), resolve(EUNOMIA, file));
    rows.add(
      `| ${site.status} | ${code(site.code)} | ${site.messages.map((m) => cell(`"${m}"`)).join(" or ")} | [${code(file.replace("apps/api/src/", ""))}](${link}) |`,
    );
  }
  out.push(
    ...rows,
    "",
    "### A message that could not be answered",
    "",
    "When a turn fails, or the customer is over their limit, the message route answers from the error",
    'catalogue (`apps/api/src/errors/catalogue.ts`), with `message` "The request could not be completed.",',
    "`details.retryable` and, where there is one, `details.customer_message`, words safe to show the",
    "customer (`{assistantName}` and `{askAbout}` are the installation's own words). The catalogue's classes",
    "that answer with an error status, some used only by the web chat. A **class** is the catalogue's name for",
    "the kind of failure; the reply carries its code, not the class:",
    "",
    "| Class | HTTP status | Code | Try again? | `details.customer_message` |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const [errorClass, entry] of Object.entries(ERROR_CATALOGUE)) {
    if (entry.httpStatus < 400) continue;
    out.push(
      `| ${code(errorClass)} | ${entry.httpStatus} | ${code(CODE_FOR_CLASS[errorClass as keyof typeof CODE_FOR_CLASS])} | ${RETRY_WORDS[entry.retry]} | ${entry.customerMessage ? cell(`"${entry.customerMessage}"`) : "none"} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
