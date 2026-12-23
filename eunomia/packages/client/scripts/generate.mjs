/**
 * Writes src/generated/api.ts from the public API's OpenAPI file
 * (docs/public-api.openapi.json). Only node is used, no packages.
 *
 *   node scripts/generate.mjs          write the file
 *   node scripts/generate.mjs --check  fail if the committed file is out of date
 *
 * The spec has no operationId, so operations are named by OPERATION_NAMES
 * below. A spec operation with neither is an error: add it here and write its
 * method in src/client.ts (src/drift.test.ts checks both).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SPEC = new URL("../../../docs/public-api.openapi.json", import.meta.url);
const OUTPUT = new URL("../src/generated/api.ts", import.meta.url);

/** "METHOD /path" in the spec to the client method's name. */
export const OPERATION_NAMES = {
  "POST /public/v1/conversations": "startConversation",
  "GET /public/v1/conversations/{id}": "getConversation",
  "POST /public/v1/conversations/{id}/messages": "sendMessage",
  "PUT /public/v1/conversations/{id}/assignee": "setAssignee",
  "PUT /public/v1/conversations/{id}/finish": "finishConversation",
  "POST /public/v1/writes/{id}/confirm": "confirmWrite",
  "GET /public/v1/writes/{id}": "getWrite",
};

const METHODS = ["get", "put", "post", "delete", "patch"];

export function operationName(method, path, operation) {
  const name = operation.operationId ?? OPERATION_NAMES[`${method.toUpperCase()} ${path}`];
  if (!name) {
    throw new Error(`No name for ${method.toUpperCase()} ${path}: add it to OPERATION_NAMES.`);
  }
  return name;
}

const pascal = (name) => name[0].toUpperCase() + name.slice(1);

/** A JSON Schema (the subset zod produces) as a TypeScript type. */
function typeOf(schema, indent = "") {
  // A description is words for the reader (docs/public-api-reference.md); it adds no type.
  if (schema === true || Object.keys(schema).every((key) => key === "description")) {
    return "unknown";
  }
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.anyOf) return schema.anyOf.map((part) => typeOf(part, indent)).join(" | ");
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => typeOf({ ...schema, type }, indent)).join(" | ");
  }
  switch (schema.type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `Array<${typeOf(schema.items ?? {}, indent)}>`;
    case "object":
      return objectType(schema, indent);
    default:
      throw new Error(`Unsupported schema: ${JSON.stringify(schema)}`);
  }
}

function objectType(schema, indent) {
  const inner = `${indent}  `;
  const required = new Set(schema.required ?? []);
  const lines = Object.entries(schema.properties ?? {}).map(
    ([key, value]) =>
      `${inner}${JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${typeOf(value, inner)};`,
  );
  const extra = schema.additionalProperties;
  if (extra !== undefined && extra !== false) {
    lines.push(`${inner}[key: string]: ${typeOf(extra === true ? {} : extra, inner)};`);
  }
  return lines.length === 0 ? "Record<string, never>" : `{\n${lines.join("\n")}\n${indent}}`;
}

const jsonSchemaOf = (content) => content?.["application/json"]?.schema;

export function render(spec) {
  const types = [];
  const operations = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS.filter((m) => item[m])) {
      const operation = item[method];
      const name = operationName(method, path, operation);
      const type = pascal(name);
      const success = Object.keys(operation.responses).find((code) => /^2\d\d$/.test(code));
      if (!success) throw new Error(`${method} ${path} has no 2xx response.`);
      const query = (operation.parameters ?? []).filter((p) => p.in === "query");
      const pathParams = (operation.parameters ?? []).filter((p) => p.in === "path");
      const body = jsonSchemaOf(operation.requestBody?.content);
      const response = jsonSchemaOf(operation.responses[success].content);
      types.push(
        `/** ${operation.summary ?? name} (${method.toUpperCase()} ${path}) */`,
        ...(body ? [`export type ${type}Body = ${typeOf(body)};`] : []),
        ...(query.length
          ? [
              `export type ${type}Query = ${typeOf({
                type: "object",
                properties: Object.fromEntries(query.map((p) => [p.name, p.schema])),
                required: query.filter((p) => p.required).map((p) => p.name),
              })};`,
            ]
          : []),
        `export type ${type}Response = ${response ? typeOf(response) : "void"};`,
        "",
      );
      operations.push(
        `  ${name}: {`,
        `    method: ${JSON.stringify(method.toUpperCase())},`,
        `    path: ${JSON.stringify(path)},`,
        `    successStatus: ${Number(success)},`,
        `    pathParams: ${JSON.stringify(pathParams.map((p) => p.name))},`,
        `    queryParams: ${JSON.stringify(query.map((p) => p.name))},`,
        `    hasBody: ${Boolean(body)},`,
        "  },",
      );
    }
  }
  const failure = jsonSchemaOf(
    Object.values(spec.paths).flatMap((item) => METHODS.map((m) => item[m]).filter(Boolean))[0]
      .responses.default?.content,
  );
  return [
    "// GENERATED from docs/public-api.openapi.json by scripts/generate.mjs. Do not edit by hand:",
    "// change the API, regenerate the spec, then run `pnpm --filter @eunomia/client generate`.",
    "",
    "/** The one shape every non-2xx response has (docs/public-api.md, Errors). */",
    `export type ApiErrorBody = ${failure ? typeOf(failure) : "unknown"};`,
    "",
    ...types,
    "/** Each operation's method, path and parameters; the client builds its requests from this. */",
    "export const OPERATIONS = {",
    ...operations,
    "} as const;",
    "",
    "export type OperationName = keyof typeof OPERATIONS;",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const generated = render(JSON.parse(readFileSync(SPEC, "utf8")));
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(OUTPUT, "utf8");
    } catch {}
    if (current !== generated) {
      console.error(
        "src/generated/api.ts is out of date: run `pnpm --filter @eunomia/client generate`.",
      );
      process.exit(1);
    }
    console.log("src/generated/api.ts is up to date.");
  } else {
    writeFileSync(OUTPUT, generated);
    console.log(`Wrote ${OUTPUT.pathname}`);
  }
}
