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
 *     (length, number range, pattern, no extra fields, fewer allowed key
 *     names through propertyNames);
 *   - a response list that no longer describes its entries (its items
 *     schema removed);
 *   - a response status code or a content type removed;
 *   - a stricter sign-in (security): a caller signed in the way v1 allowed
 *     can no longer call the operation, because a sign-in method, a scope or
 *     a second method is now needed, or a method's definition changed (said
 *     as such, naming the method, with its old and new definition).
 * Additive changes pass: new paths, methods, status codes, optional request
 * fields, response fields, and new enum values in responses (partners ignore
 * what they do not know: docs/public-api.md, "Versioning").
 *
 * A looser sign-in (an operation that now accepts a caller v1 refused, or no
 * sign-in at all) does not break a partner's code, so it passes, but it is
 * printed as a note to review: opening a route up is a security decision the
 * pull request's reviewer should see. In GitHub Actions (GITHUB_ACTIONS=true)
 * each note is also written as a "::warning" line, which GitHub shows on the
 * pull request's checks page; the exit code is the same either way.
 *
 * Scope: only the OpenAPI and JSON Schema features this spec uses: the
 * schema keywords in SCHEMA_KEYWORDS and the keys in OPENAPI_KEYS. Anything
 * else, such as $ref, oneOf, a response's headers or an operation's
 * callbacks, stops the check with exit code 2 and says so, instead of passing
 * something it cannot read.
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

/**
 * The OpenAPI keys this check understands, for each kind of object it reads.
 * Some are only words for people and tools (summary, description and so on);
 * the rest are compared. Any other key, at any of these levels, stops the
 * check, so a feature that changes what partners send or get (a response's
 * headers, path-level parameters, a parameter's style) cannot pass unread.
 * Extension keys ("x-...") are refused too: the check cannot know what a tool
 * does with them.
 */
const OPENAPI_KEYS = {
  "the spec": ["openapi", "info", "paths", "components", "security", "tags", "externalDocs"],
  "a path": [...METHODS, "summary", "description"],
  "an operation": [
    "summary",
    "description",
    "operationId",
    "tags",
    "externalDocs",
    "deprecated",
    "security",
    "parameters",
    "requestBody",
    "responses",
  ],
  "a parameter": ["name", "in", "required", "schema", "description", "deprecated", "example"],
  "a request body": ["required", "content", "description"],
  "a response": ["description", "content"],
  "a content type": ["schema", "example", "examples"],
};

/** A spec this check cannot read safely. */
export class UnsupportedSpecError extends Error {}

function checkKeys(value, kind, where) {
  if (!isObject(value)) throw new UnsupportedSpecError(`${where}: ${kind} must be an object`);
  const allowed = OPENAPI_KEYS[kind];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new UnsupportedSpecError(
        `${where}: the key "${key}" in ${kind} is not understood by this check; ` +
          "extend scripts/check-api-compat.mjs (and its tests) before using it",
      );
    }
  }
}

/** Checks every object of a spec this check reads for keys it does not know. */
function checkSpecKeys(spec, label) {
  checkKeys(spec, "the spec", `the ${label}`);
  for (const [path, item] of Object.entries(spec.paths)) {
    checkKeys(item, "a path", `the ${label}, ${path}`);
    for (const method of METHODS) {
      const op = item[method];
      if (op === undefined) continue;
      const where = `the ${label}, ${method.toUpperCase()} ${path}`;
      checkKeys(op, "an operation", where);
      for (const param of op.parameters ?? []) checkKeys(param, "a parameter", where);
      if (op.requestBody !== undefined) {
        checkKeys(op.requestBody, "a request body", where);
        for (const media of Object.values(op.requestBody.content ?? {})) {
          checkKeys(media, "a content type", where);
        }
      }
      for (const response of Object.values(op.responses ?? {})) {
        checkKeys(response, "a response", where);
        for (const media of Object.values(response.content ?? {})) {
          checkKeys(media, "a content type", where);
        }
      }
    }
  }
}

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
  // propertyNames is the rule every key name must follow (key names are always
  // strings, so no rule means "any string"). A stricter rule refuses requests
  // whose key names the old one accepted.
  if (after.propertyNames !== undefined) {
    compareRequestSchema(
      keyNameRule(before.propertyNames),
      keyNameRule(after.propertyNames),
      `${name} (its key names)`,
      where,
      report,
    );
  }
}

/** A propertyNames schema with its implied type: key names are strings. */
function keyNameRule(schema) {
  if (schema === undefined) return { type: "string" };
  if (!isObject(schema)) return schema; // checkKeywords refuses it with a clear message.
  return schema.type === undefined && !schema.anyOf ? { ...schema, type: "string" } : schema;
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
  } else if (before.items) {
    report(
      `response field ${name} no longer describes its entries (its items schema was ` +
        "removed), so they could now be anything",
    );
  }
  // propertyNames in a response is not compared: a stricter rule for key names
  // only means partners see fewer kinds of key, and a looser one is like a new
  // field, which partners must ignore.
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

/**
 * The sign-in methods a spec defines, each as a canonical text of what a caller
 * must send, so that two methods with the same definition match whatever they
 * are called. Words for people (description, bearerFormat) are left out.
 */
function signInMethods(spec, label) {
  const schemes = spec.components?.securitySchemes ?? {};
  if (!isObject(schemes)) {
    throw new UnsupportedSpecError(`the ${label}'s components.securitySchemes is not an object`);
  }
  const canonical = new Map();
  for (const [name, scheme] of Object.entries(schemes)) {
    if (!isObject(scheme)) {
      throw new UnsupportedSpecError(`the ${label}'s sign-in method ${name} is not an object`);
    }
    const { description: _description, bearerFormat: _bearerFormat, ...rest } = scheme;
    // The HTTP scheme name (bearer, basic) is not case-sensitive.
    if (typeof rest.scheme === "string") rest.scheme = rest.scheme.toLowerCase();
    canonical.set(name, stableText(rest));
  }
  return canonical;
}

/** JSON text with object keys sorted, so equal definitions give equal text. */
function stableText(value) {
  if (Array.isArray(value)) return `[${value.map(stableText).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableText(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * An operation's sign-in requirement as a list of alternatives (a caller must
 * meet one); each alternative is a list of methods a caller must use together,
 * each with the scopes (named permissions) it must carry. An empty list of
 * alternatives, or none at all, means anyone may call it: one alternative
 * that needs nothing.
 */
function signInAlternatives(spec, op, methods, where) {
  const list = op.security ?? spec.security ?? [];
  if (!Array.isArray(list)) throw new UnsupportedSpecError(`${where}: security must be a list`);
  if (list.length === 0) return [[]];
  return list.map((alternative) => {
    if (!isObject(alternative)) {
      throw new UnsupportedSpecError(`${where}: each security entry must be an object`);
    }
    return Object.entries(alternative).map(([name, scopes]) => {
      if (!methods.has(name)) {
        throw new UnsupportedSpecError(
          `${where}: the sign-in method ${name} is not defined in components.securitySchemes`,
        );
      }
      if (!Array.isArray(scopes)) {
        throw new UnsupportedSpecError(`${where}: the scopes of ${name} must be a list`);
      }
      return { name, method: methods.get(name), scopes: new Set(scopes) };
    });
  });
}

/**
 * True when a caller who meets `held` also meets `needed`. Methods match when
 * their definitions are the same; with `sameName`, a method whose name
 * `sameName` accepts also matches the method of the same name, whatever its
 * definition (used to set a redefinition aside and look for anything else).
 */
function meets(held, needed, sameName = () => false) {
  return needed.every((need) =>
    held.some(
      (have) =>
        (have.method === need.method || (have.name === need.name && sameName(have.name))) &&
        [...need.scopes].every((scope) => have.scopes.has(scope)),
    ),
  );
}

function describeAlternative(alternative) {
  if (alternative.length === 0) return "no sign-in";
  return alternative
    .map(({ name, scopes }) =>
      scopes.size === 0 ? name : `${name} with the scope(s) ${[...scopes].sort().join(", ")}`,
    )
    .join(" together with ");
}

function describeSignIn(alternatives) {
  return alternatives.map(describeAlternative).join(" or ");
}

/**
 * A sign-in method's definition in plain key=value words, such as
 * "type=http scheme=bearer", leaving out words for people.
 */
function describeDefinition(spec, name) {
  const {
    description: _description,
    bearerFormat: _bearerFormat,
    ...rest
  } = spec.components.securitySchemes[name];
  return Object.keys(rest)
    .sort()
    .map((key) => `${key}=${typeof rest[key] === "string" ? rest[key] : stableText(rest[key])}`)
    .join(" ");
}

/**
 * Sign-in (the operation's security). Stricter is breaking: a caller who
 * signed in the way v1 allowed is refused. Looser goes to `note` only: see
 * the file comment.
 *
 * A sign-in method that keeps its name but changes its definition is said
 * plainly, once per method and operation, instead of as "now needs" the same
 * name. If, with that redefinition set aside, the sign-in is still stricter
 * (say a new scope on another method), that is said too. A looser note is
 * left out only when v1 already accepted the redefined method, by name, in
 * the same way on this operation; a redefined method that this operation
 * did not accept in v1 is a new way in and keeps its note.
 */
function compareSignIn(before, after, context, where, say, note) {
  const old = signInAlternatives(context.baseline, before, context.baselineMethods, where);
  const now = signInAlternatives(context.current, after, context.currentMethods, where);
  const isRedefined = (name) =>
    context.baselineMethods.has(name) &&
    context.currentMethods.has(name) &&
    context.baselineMethods.get(name) !== context.currentMethods.get(name);
  const redefinedSaid = new Set();
  for (const held of old) {
    if (now.some((needed) => meets(held, needed))) continue;
    const redefined = held.map(({ name }) => name).filter(isRedefined);
    for (const name of redefined) {
      if (redefinedSaid.has(name)) continue;
      redefinedSaid.add(name);
      say(
        `the definition of the sign-in method ${name} changed in components.securitySchemes ` +
          "(the spec's list of sign-in methods), so a caller signing in the way v1 described " +
          `is now refused (v1: ${describeDefinition(context.baseline, name)}; ` +
          `now: ${describeDefinition(context.current, name)})`,
      );
    }
    if (redefined.length === 0 || !now.some((needed) => meets(held, needed, isRedefined))) {
      say(
        `the sign-in it needs is stricter: a caller using ${describeAlternative(held)} is now ` +
          `refused (it now needs ${describeSignIn(now)})`,
      );
    }
  }
  for (const held of now) {
    // Set a redefinition aside only where v1 accepted that name here already:
    // then the caller is "new" only because the method changed, which is
    // reported above as breaking.
    if (old.some((needed) => meets(held, needed, isRedefined))) continue;
    note(
      `the sign-in it needs is looser: a caller using ${describeAlternative(held)} is now ` +
        `accepted (v1 needed ${describeSignIn(old)}). This does not break partners, but ` +
        "check that opening it up was meant",
    );
  }
}

function compareOperation(method, path, before, after, context) {
  const where = `${method.toUpperCase()} ${path}`;
  const say = (message) => context.report({ where, message });
  compareSignIn(before, after, context, where, say, (message) => context.note({ where, message }));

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
    // "status 201" or "default (error) response" before a field's message;
    // "the status 201 response" or "the default (error) response" on its own.
    const label = status === "default" ? "default (error) response" : `status ${status}`;
    const whole =
      status === "default" ? "the default (error) response" : `the status ${status} response`;
    if (!match) {
      say(`${whole} was removed`);
      continue;
    }
    for (const [type, media] of Object.entries(response.content ?? {})) {
      const newMedia = match.content?.[type];
      if (!newMedia) say(`${whole} no longer returns ${type}`);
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
 * check cannot read. Changes worth a reviewer's look that break nothing (a
 * looser sign-in) are pushed to `notes`, in the same shape, when it is given.
 */
export function compareSpecs(baseline, current, notes = []) {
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
    checkSpecKeys(spec, label);
  }
  const problems = [];
  const report = (problem) => problems.push(problem);
  const context = {
    baseline,
    current,
    baselineMethods: signInMethods(baseline, "baseline"),
    currentMethods: signInMethods(current, "current spec"),
    report,
    note: (item) => notes.push(item),
  };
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
        compareOperation(method, path, item[method], match[method], context);
      }
    }
  }
  return problems;
}

/** The title of a note's GitHub Actions warning. */
const NOTE_TITLE = "Looser sign-in on the partner API";

/**
 * GitHub Actions reads "::warning title=...::message" lines as warnings. The
 * message must not contain %, a carriage return or a line break unescaped; a
 * property such as the title must not contain a colon or a comma either.
 */
function actionsData(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function actionsProperty(text) {
  return actionsData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/** One GitHub Actions warning line, with its title and message escaped. */
export function actionsWarning(title, message) {
  return `::warning title=${actionsProperty(title)}::${actionsData(message)}`;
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
  const notes = [];
  try {
    problems = compareSpecs(baseline, current, notes);
  } catch (error) {
    if (!(error instanceof UnsupportedSpecError)) throw error;
    console.error(`check-api-compat: cannot check: ${error.message}`);
    process.exit(2);
  }

  // In GitHub Actions each note is also written as a warning command, so it
  // shows on the pull request's checks page and not only inside a green log.
  const inActions = process.env.GITHUB_ACTIONS === "true";
  for (const { where, message } of notes) {
    console.log(`Note: ${where}: ${message}.`);
    if (inActions) {
      console.log(actionsWarning(NOTE_TITLE, `${where}: ${message}.`));
    }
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
