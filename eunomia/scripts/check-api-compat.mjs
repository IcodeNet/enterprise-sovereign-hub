#!/usr/bin/env node
/**
 * API compatibility check for the partner API (E12, item 5 of section 4 in
 * docs/industrialisation/22-e12-packaging-inventory.md).
 *
 * Compares the current spec (docs/public-api.openapi.json, the OpenAPI file
 * generated from the API's own route schemas) with the frozen spec of the
 * released major version (docs/api-baselines/public-api.v1.openapi.json) and
 * fails on a breaking change: one that can stop a partner's working code from
 * working. The drift tests only check that the spec, the routes and the client
 * agree with each other today; this checks that today still keeps v1's
 * promises.
 *
 * Breaking (each printed in plain English with its method and path):
 *   - a path or a method removed;
 *   - a response field removed or renamed, or no longer always present;
 *   - a response field's type changed, or an allowed value (enum) removed;
 *   - a new required request field or parameter, or an optional one made
 *     required; a request body made required;
 *   - a request field's type or enum narrowed, or a tighter limit on it
 *     (length, number range, pattern, no extra fields);
 *   - a response status code or a content type removed.
 * Additive changes pass: new paths, methods, status codes, optional request
 * fields, response fields, and new enum values in responses (partners ignore
 * what they do not know: docs/public-api.md, "Versioning").
 *
 * Scope: only the OpenAPI and JSON Schema features this spec uses (listed in
 * SCHEMA_KEYWORDS). Any other keyword, such as $ref or oneOf, stops the check
 * with exit code 2 and says so, instead of passing something it cannot read.
 * A path parameter's name is not part of the promise: /a/{id} and
 * /a/{conversation_id} are the same route to a caller.
 *
 * Usage (from eunomia/), also `pnpm api:compat`:
 *   node scripts/check-api-compat.mjs
 *   node scripts/check-api-compat.mjs --baseline <file> --current <file>
 * Exit codes: 0 compatible, 1 breaking changes found, 2 usage error or a spec
 * the check cannot read.
 *
 * The baseline may be replaced only when a new major version is released on
 * purpose, an owner decision: docs/api-baselines/README.md.
 */
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WORKSPACE = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_BASELINE = "docs/api-baselines/public-api.v1.openapi.json";
const DEFAULT_CURRENT = "docs/public-api.openapi.json";
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

/** The JSON Schema keywords this check understands; anything else stops it. */
const SCHEMA_KEYWORDS = new Set([
  "type",
  "enum",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "items",
  "anyOf",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  // Words for people and tools only; they promise nothing a caller relies on.
  "description",
  "title",
  "format",
  "examples",
  "default",
]);

/** A spec this check cannot read safely. */
export class UnsupportedSpecError extends Error {}

/** "/a/{id}/b" -> "/a/{}/b": the route as a caller sees it. */
function routeKey(path) {
  return path.replace(/\{[^}]*\}/g, "{}");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkKeywords(schema, where) {
  if (!isObject(schema)) throw new UnsupportedSpecError(`${where}: a schema must be an object`);
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.has(key)) {
      throw new UnsupportedSpecError(
        `${where}: the schema keyword "${key}" is not understood by this check; ` +
          "extend scripts/check-api-compat.mjs (and its tests) before using it",
      );
    }
  }
}

/** The set of JSON types a schema allows, or null for "anything". */
function types(schema) {
  if (schema.type === undefined) return null;
  return new Set(Array.isArray(schema.type) ? schema.type : [schema.type]);
}

function describeTypes(set) {
  return set === null ? "anything" : [...set].sort().join(" or ");
}

/** A short name for an anyOf branch, used to pair old and new branches. */
function branchKey(schema) {
  const set = types(schema);
  return set === null ? "anything" : [...set].sort().join("|");
}

function quoteList(values) {
  return values.map((value) => JSON.stringify(value)).join(", ");
}

/**
 * Compares one schema in a request (what partners send). Breaking when the
 * new schema refuses something the old one accepted.
 */
function compareRequestSchema(before, after, field, where, report) {
  checkKeywords(before, where);
  checkKeywords(after, where);
  const name = field || "the body";

  if (before.anyOf || after.anyOf) {
    const oldBranches = new Map((before.anyOf ?? [before]).map((s) => [branchKey(s), s]));
    const newBranches = new Map((after.anyOf ?? [after]).map((s) => [branchKey(s), s]));
    for (const [key, schema] of oldBranches) {
      const match = newBranches.get(key);
      if (!match) report(`request field ${name} no longer accepts ${key.replaceAll("|", " or ")}`);
      else compareRequestSchema(schema, match, field, where, report);
    }
    return;
  }

  const oldTypes = types(before);
  const newTypes = types(after);
  if (newTypes !== null) {
    const lost = oldTypes === null ? null : [...oldTypes].filter((t) => !newTypes.has(t));
    // integer is a kind of number, so number -> integer narrows and the
    // reverse widens.
    if (oldTypes === null || lost.some((t) => !(t === "integer" && newTypes.has("number")))) {
      report(
        `request field ${name} narrowed its type from ${describeTypes(oldTypes)} ` +
          `to ${describeTypes(newTypes)}`,
      );
      return;
    }
  }

  if (after.enum) {
    if (!before.enum) {
      report(`request field ${name} now accepts only ${quoteList(after.enum)}`);
    } else {
      const removed = before.enum.filter((value) => !after.enum.includes(value));
      if (removed.length > 0) {
        report(`request field ${name} no longer accepts the value(s) ${quoteList(removed)}`);
      }
    }
  }

  // Limits: a higher lower bound or a lower upper bound refuses old requests.
  const lowerBounds = [
    ["minLength", "minimum length"],
    ["minimum", "minimum"],
    ["exclusiveMinimum", "exclusive minimum"],
  ];
  const upperBounds = [
    ["maxLength", "maximum length"],
    ["maximum", "maximum"],
    ["exclusiveMaximum", "exclusive maximum"],
  ];
  for (const [key, words] of lowerBounds) {
    if (after[key] !== undefined && (before[key] === undefined || after[key] > before[key])) {
      report(
        `request field ${name} raised its ${words} from ${before[key] ?? "none"} to ${after[key]}`,
      );
    }
  }
  for (const [key, words] of upperBounds) {
    if (after[key] !== undefined && (before[key] === undefined || after[key] < before[key])) {
      report(
        `request field ${name} lowered its ${words} from ${before[key] ?? "none"} to ${after[key]}`,
      );
    }
  }
  if (after.pattern !== undefined && after.pattern !== before.pattern) {
    report(
      `request field ${name} has a new pattern ${JSON.stringify(after.pattern)} ` +
        `(was ${before.pattern === undefined ? "none" : JSON.stringify(before.pattern)})`,
    );
  }

  const oldProps = before.properties ?? {};
  const newProps = after.properties ?? {};
  const oldRequired = new Set(before.required ?? []);
  const newRequired = new Set(after.required ?? []);
  const prefix = field ? `${field}.` : "";
  for (const key of newRequired) {
    if (oldRequired.has(key)) continue;
    report(
      key in oldProps
        ? `request field ${prefix}${key} is now required (it was optional)`
        : `new required request field ${prefix}${key}`,
    );
  }
  const closedNow = after.additionalProperties === false;
  if (closedNow && before.additionalProperties !== false) {
    report(`request field ${name} now refuses fields it does not list`);
  }
  for (const [key, schema] of Object.entries(oldProps)) {
    if (key in newProps) {
      compareRequestSchema(schema, newProps[key], `${prefix}${key}`, where, report);
    } else if (closedNow) {
      report(`request field ${prefix}${key} was removed, so requests that send it are refused`);
    }
  }
  if (isObject(before.additionalProperties) && isObject(after.additionalProperties)) {
    compareRequestSchema(
      before.additionalProperties,
      after.additionalProperties,
      `${prefix}*`,
      where,
      report,
    );
  }
  if (before.items && after.items) {
    compareRequestSchema(before.items, after.items, `${name}[]`, where, report);
  }
}

/**
 * Compares one schema in a response (what partners read). Breaking when a
 * field partners read is gone, may now be missing, changes type, or loses an
 * allowed value. New fields and new enum values are fine.
 */
function compareResponseSchema(before, after, field, where, report) {
  checkKeywords(before, where);
  checkKeywords(after, where);
  const name = field || "the body";

  if (before.anyOf || after.anyOf) {
    const oldBranches = new Map((before.anyOf ?? [before]).map((s) => [branchKey(s), s]));
    const newBranches = new Map((after.anyOf ?? [after]).map((s) => [branchKey(s), s]));
    for (const key of oldBranches.keys()) {
      if (!newBranches.has(key)) report(`response field ${name} can no longer be ${key}`);
    }
    for (const [key, schema] of newBranches) {
      const match = oldBranches.get(key);
      if (!match) report(`response field ${name} can now be ${key}, which partners do not expect`);
      else compareResponseSchema(match, schema, field, where, report);
    }
    return;
  }

  const oldTypes = describeTypes(types(before));
  const newTypes = describeTypes(types(after));
  if (oldTypes !== newTypes) {
    report(`response field ${name} changed type from ${oldTypes} to ${newTypes}`);
    return;
  }

  if (before.enum) {
    const removed = after.enum ? before.enum.filter((value) => !after.enum.includes(value)) : [];
    if (removed.length > 0) {
      report(`response field ${name} lost the value(s) ${quoteList(removed)}`);
    }
  }

  const oldProps = before.properties ?? {};
  const newProps = after.properties ?? {};
  const newRequired = new Set(after.required ?? []);
  const prefix = field ? `${field}.` : "";
  for (const [key, schema] of Object.entries(oldProps)) {
    if (!(key in newProps)) {
      report(`response field ${prefix}${key} was removed or renamed`);
      continue;
    }
    if ((before.required ?? []).includes(key) && !newRequired.has(key)) {
      report(`response field ${prefix}${key} is no longer always present`);
    }
    compareResponseSchema(schema, newProps[key], `${prefix}${key}`, where, report);
  }
  if (isObject(before.additionalProperties) && isObject(after.additionalProperties)) {
    compareResponseSchema(
      before.additionalProperties,
      after.additionalProperties,
      `${prefix}*`,
      where,
      report,
    );
  }
  if (before.items && after.items) {
    compareResponseSchema(before.items, after.items, `${name}[]`, where, report);
  }
}

/**
 * An operation's parameters (path, query, header), keyed by where they go and
 * their name; a path parameter by its position instead, since its name is free.
 */
function parametersByKey(list) {
  let pathIndex = 0;
  return new Map(
    (list ?? []).map((p) => [p.in === "path" ? `path#${pathIndex++}` : `${p.in}:${p.name}`, p]),
  );
}

function compareOperation(method, path, before, after, report) {
  const where = `${method.toUpperCase()} ${path}`;
  const say = (message) => report({ where, message });

  const oldParams = parametersByKey(before.parameters);
  const newParams = parametersByKey(after.parameters);
  for (const [key, param] of newParams) {
    const old = oldParams.get(key);
    const label = `${param.in} parameter ${param.name}`;
    if (!old) {
      if (param.required) say(`new required ${label}`);
      continue;
    }
    if (param.required && !old.required) say(`${label} is now required (it was optional)`);
    if (old.schema && param.schema) {
      compareRequestSchema(old.schema, param.schema, `(${label})`, where, (message) =>
        say(message.replace(/^request field \((.*?)\)/, "$1")),
      );
    }
  }
  for (const [key, param] of oldParams) {
    if (!newParams.has(key)) say(`${param.in} parameter ${param.name} was removed`);
  }

  // Request body.
  const oldBody = before.requestBody;
  const newBody = after.requestBody;
  if (newBody) {
    if (!oldBody) {
      if (newBody.required) say("a request body is now required");
    } else {
      if (newBody.required && !oldBody.required) say("the request body is now required");
      for (const [type, media] of Object.entries(oldBody.content ?? {})) {
        const match = newBody.content?.[type];
        if (!match) say(`the request body no longer accepts ${type}`);
        else if (media.schema && match.schema) {
          compareRequestSchema(media.schema, match.schema, "", where, say);
        }
      }
    }
  } else if (oldBody) {
    say("the request body was removed, so requests that send one may be refused");
  }

  // Responses: every status code partners could get before must still exist,
  // with the same content types and every field it promised.
  for (const [status, response] of Object.entries(before.responses ?? {})) {
    const match = after.responses?.[status];
    const label = status === "default" ? "the default (error) response" : `status ${status}`;
    if (!match) {
      say(`response ${label} was removed`);
      continue;
    }
    for (const [type, media] of Object.entries(response.content ?? {})) {
      const newMedia = match.content?.[type];
      if (!newMedia) say(`response ${label} no longer returns ${type}`);
      else if (media.schema && newMedia.schema) {
        compareResponseSchema(media.schema, newMedia.schema, "", where, (message) =>
          say(`${label}: ${message}`),
        );
      }
    }
  }
}

/**
 * Every breaking change from `baseline` to `current`, as
 * [{ where: "POST /public/v1/conversations", message: "..." }], in a stable
 * order. Empty means compatible. Throws UnsupportedSpecError for a spec the
 * check cannot read.
 */
export function compareSpecs(baseline, current) {
  for (const [label, spec] of [
    ["baseline", baseline],
    ["current spec", current],
  ]) {
    if (!isObject(spec) || !isObject(spec.paths)) {
      throw new UnsupportedSpecError(`the ${label} has no "paths" object`);
    }
    if (JSON.stringify(spec).includes('"$ref"')) {
      throw new UnsupportedSpecError(
        `the ${label} uses $ref, which this check does not follow; extend it first`,
      );
    }
  }
  const problems = [];
  const report = (problem) => problems.push(problem);
  const currentRoutes = new Map(
    Object.entries(current.paths).map(([path, item]) => [routeKey(path), item]),
  );
  for (const [path, item] of Object.entries(baseline.paths)) {
    const match = currentRoutes.get(routeKey(path));
    for (const method of METHODS) {
      if (!item[method]) continue;
      if (!match) {
        report({ where: `${method.toUpperCase()} ${path}`, message: "the path was removed" });
      } else if (!match[method]) {
        report({ where: `${method.toUpperCase()} ${path}`, message: "the method was removed" });
      } else {
        compareOperation(method, path, item[method], match[method], report);
      }
    }
  }
  return problems;
}

function countOperations(spec) {
  return Object.values(spec.paths).reduce(
    (sum, item) => sum + METHODS.filter((method) => item[method]).length,
    0,
  );
}

function usageError(message) {
  console.error(`check-api-compat: ${message}`);
  console.error("usage: node scripts/check-api-compat.mjs [--baseline <file>] [--current <file>]");
  process.exit(2);
}

function readSpec(file, label) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    usageError(`cannot read the ${label} ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    usageError(`the ${label} ${file} is not valid JSON: ${error.message}`);
  }
}

function main(argv) {
  const files = { baseline: DEFAULT_BASELINE, current: DEFAULT_CURRENT };
  for (let i = 0; i < argv.length; i++) {
    const match = /^--(baseline|current)(?:=(.*))?$/.exec(argv[i]);
    if (!match) usageError(`unknown argument ${JSON.stringify(argv[i])}`);
    const value = match[2] ?? argv[++i];
    if (!value) usageError(`--${match[1]} needs a file`);
    files[match[1]] = value;
  }
  const baselinePath = resolve(WORKSPACE, files.baseline);
  const currentPath = resolve(WORKSPACE, files.current);
  const show = (file) => relative(WORKSPACE, file) || file;
  const baseline = readSpec(baselinePath, "baseline");
  const current = readSpec(currentPath, "current spec");

  let problems;
  try {
    problems = compareSpecs(baseline, current);
  } catch (error) {
    if (!(error instanceof UnsupportedSpecError)) throw error;
    console.error(`check-api-compat: cannot check: ${error.message}`);
    process.exit(2);
  }

  if (problems.length === 0) {
    console.log(
      `API compatibility check passed: ${show(currentPath)} keeps every promise of ` +
        `${show(baselinePath)} (${Object.keys(baseline.paths).length} paths, ` +
        `${countOperations(baseline)} operations).`,
    );
    return;
  }
  console.error(
    `API compatibility check FAILED: ${problems.length} breaking change(s) in ` +
      `${show(currentPath)} against ${show(baselinePath)}:`,
  );
  for (const { where, message } of problems) console.error(`  - ${where}: ${message}`);
  console.error(
    "\nA partner's code written for this version could stop working. Make the change " +
      "additive instead (a new optional field or a new path), or, for a deliberate break, " +
      "ask the owner for a new major version (/public/v2). Do not edit the baseline to make " +
      "this pass: see docs/api-baselines/README.md.",
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
