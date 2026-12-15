/**
 * Tests for scripts/check-api-compat.mjs, the partner API compatibility check
 * (E12, item 5 of section 4 in docs/industrialisation/22-e12-packaging-inventory.md).
 *
 * Each rule gets a small fixture spec: a copy of FIXTURE with one change.
 * Breaking changes must be reported with their method and path; additive ones
 * must pass. The committed v1 baseline is also compared with itself and with
 * today's spec, and the command line is run on temporary files for its exit
 * codes.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { UnsupportedSpecError, actionsWarning, compareSpecs } from "./check-api-compat.mjs";

const SCRIPT = fileURLToPath(new URL("./check-api-compat.mjs", import.meta.url));
const BASELINE = new URL("../docs/api-baselines/public-api.v1.openapi.json", import.meta.url);
const CURRENT = new URL("../docs/public-api.openapi.json", import.meta.url);

const PATH = "/public/v1/things/{id}";

/** A small spec with the same constructs as the real one. */
const FIXTURE = {
  openapi: "3.1.0",
  info: { title: "fixture", version: "1.0.0" },
  components: { securitySchemes: { platformKey: { type: "http", scheme: "bearer" } } },
  paths: {
    [PATH]: {
      get: {
        security: [{ platformKey: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "customer_id", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          200: {
            description: "Success",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    status: { type: "string", enum: ["open", "finished"] },
                    note: { type: ["string", "null"] },
                    amount: { anyOf: [{ type: "integer" }, { type: "null" }] },
                    turns: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: { number: { type: "integer" }, reply: { type: "string" } },
                        required: ["number", "reply"],
                      },
                    },
                  },
                  required: ["id", "status", "note", "amount", "turns"],
                },
              },
            },
          },
          default: { description: "Any failure", content: { "application/json": { schema: {} } } },
        },
      },
      post: {
        security: [{ platformKey: [] }],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  id: { type: "string", minLength: 1, maxLength: 256 },
                  channel: { type: "string", enum: ["web", "email"] },
                  amount: { type: "integer", exclusiveMinimum: 0, maximum: 1000 },
                  metadata: { type: "object" },
                },
                required: ["id", "channel"],
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          201: {
            description: "Created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { id: { type: "string" } },
                  required: ["id"],
                },
              },
            },
          },
          default: { description: "Any failure", content: { "application/json": { schema: {} } } },
        },
      },
    },
  },
};

/** A deep copy of FIXTURE changed by `edit`. */
function changed(edit) {
  const copy = structuredClone(FIXTURE);
  edit(copy.paths[PATH]);
  return copy;
}

const getResponse = (item) => item.get.responses[200].content["application/json"].schema;
const postBody = (item) => item.post.requestBody.content["application/json"].schema;

/** The breaking changes as "METHOD path: message" lines. */
function problems(after) {
  return compareSpecs(FIXTURE, after).map(({ where, message }) => `${where}: ${message}`);
}

/** Exactly one problem, matching `pattern`, on `method`. */
function assertOne(after, method, pattern) {
  const found = problems(after);
  assert.equal(found.length, 1, `expected one problem, got:\n${found.join("\n")}`);
  assert.ok(found[0].startsWith(`${method} ${PATH}: `), found[0]);
  assert.match(found[0], pattern);
}

test("the fixture and today's v1 baseline are each compatible with themselves", () => {
  assert.deepEqual(problems(structuredClone(FIXTURE)), []);
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  assert.deepEqual(compareSpecs(baseline, structuredClone(baseline)), []);
});

test("today's spec keeps every promise of the v1 baseline", () => {
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const current = JSON.parse(readFileSync(CURRENT, "utf8"));
  assert.equal(Object.keys(baseline.paths).length, 7);
  assert.deepEqual(compareSpecs(baseline, current), []);
});

// Rule 1: a removed path or method.
test("a removed path is breaking, for each of its methods", () => {
  const after = structuredClone(FIXTURE);
  delete after.paths[PATH];
  assert.deepEqual(problems(after), [
    `GET ${PATH}: the path was removed`,
    `POST ${PATH}: the path was removed`,
  ]);
});

test("a removed method is breaking", () => {
  assertOne(
    changed((item) => delete item.post),
    "POST",
    /the method was removed$/,
  );
});

// Rule 2: a removed or renamed response field.
test("a removed or renamed response field is breaking, also inside a list", () => {
  assertOne(
    changed((item) => {
      const schema = getResponse(item);
      schema.properties.state = schema.properties.status;
      delete schema.properties.status;
      schema.required = schema.required.map((key) => (key === "status" ? "state" : key));
    }),
    "GET",
    /status 200: response field status was removed or renamed$/,
  );
  assertOne(
    changed((item) => delete getResponse(item).properties.turns.items.properties.reply),
    "GET",
    /response field turns\[\]\.reply was removed or renamed$/,
  );
});

test("a response field that is no longer always present is breaking", () => {
  assertOne(
    changed((item) => {
      getResponse(item).required = ["id", "status", "note", "turns"];
    }),
    "GET",
    /response field amount is no longer always present$/,
  );
});

// Rule 3: a new required request field or parameter.
test("a new required request field is breaking", () => {
  assertOne(
    changed((item) => {
      postBody(item).properties.reason = { type: "string" };
      postBody(item).required.push("reason");
    }),
    "POST",
    /new required request field reason$/,
  );
});

test("an optional request field made required is breaking", () => {
  assertOne(
    changed((item) => postBody(item).required.push("amount")),
    "POST",
    /request field amount is now required \(it was optional\)$/,
  );
});

test("a new required parameter, or an optional one made required, is breaking", () => {
  assertOne(
    changed((item) =>
      item.get.parameters.push({
        name: "region",
        in: "query",
        required: true,
        schema: { type: "string" },
      }),
    ),
    "GET",
    /new required query parameter region$/,
  );
  assertOne(
    changed((item) => {
      item.get.parameters[1].required = true;
    }),
    "GET",
    /query parameter customer_id is now required \(it was optional\)$/,
  );
});

// Rule 4: a narrowed type or enum.
test("a narrowed request type or enum is breaking", () => {
  assertOne(
    changed((item) => {
      postBody(item).properties.channel.enum = ["web"];
    }),
    "POST",
    /request field channel no longer accepts the value\(s\) "email"$/,
  );
  assertOne(
    changed((item) => {
      postBody(item).properties.metadata = { type: "string" };
    }),
    "POST",
    /request field metadata narrowed its type from object to string$/,
  );
  assertOne(
    changed((item) => {
      item.get.parameters[1].schema = { type: "string", enum: ["a"] };
    }),
    "GET",
    /query parameter customer_id now accepts only "a"$/,
  );
});

test("a tighter request limit is breaking", () => {
  assertOne(
    changed((item) => {
      postBody(item).properties.id.maxLength = 128;
    }),
    "POST",
    /request field id lowered its maximum length from 256 to 128$/,
  );
  assertOne(
    changed((item) => {
      postBody(item).properties.amount.exclusiveMinimum = 10;
    }),
    "POST",
    /request field amount raised its exclusive minimum from 0 to 10$/,
  );
  assertOne(
    changed((item) => {
      postBody(item).properties.id.pattern = "^[a-z]+$";
    }),
    "POST",
    /request field id has a new pattern/,
  );
});

test("a response field's changed type or lost enum value is breaking", () => {
  assertOne(
    changed((item) => {
      getResponse(item).properties.status.enum = ["open"];
    }),
    "GET",
    /response field status lost the value\(s\) "finished"$/,
  );
  assertOne(
    changed((item) => {
      getResponse(item).properties.note = { type: "string" };
    }),
    "GET",
    /response field note changed type from null or string to string$/,
  );
  assertOne(
    changed((item) => {
      getResponse(item).properties.amount = { anyOf: [{ type: "integer" }] };
    }),
    "GET",
    /amount can no longer be null/,
  );
  assertOne(
    changed((item) => {
      getResponse(item).properties.amount.anyOf.push({ type: "string" });
    }),
    "GET",
    /response field amount can now be string, which partners do not expect$/,
  );
});

// Rule 5: a removed response status code.
test("a removed response status code is breaking", () => {
  assertOne(
    changed((item) => {
      item.post.responses = { 200: item.post.responses[201], default: item.post.responses.default };
    }),
    "POST",
    /: the status 201 response was removed$/,
  );
  assertOne(
    changed((item) => delete item.get.responses.default),
    "GET",
    /: the default \(error\) response was removed$/,
  );
});

// Rule 6: a stricter sign-in (the operation's security).
test("a stricter sign-in is breaking", () => {
  // A scope (a named permission) now needed.
  assertOne(
    changed((item) => {
      item.get.security = [{ platformKey: ["read"] }];
    }),
    "GET",
    /: the sign-in it needs is stricter: a caller using platformKey is now refused \(it now needs platformKey with the scope\(s\) read\)$/,
  );
  // A second sign-in method needed together with the first.
  const twoMethods = changed((item) => {
    item.post.security = [{ platformKey: [], partnerCert: [] }];
  });
  twoMethods.components.securitySchemes.partnerCert = { type: "mutualTLS" };
  assertOne(twoMethods, "POST", /now needs platformKey together with partnerCert\)$/);
  // The method itself changed: a key in a header instead of a bearer token.
  const otherMethod = structuredClone(FIXTURE);
  otherMethod.components.securitySchemes.platformKey = {
    type: "apiKey",
    in: "header",
    name: "X-Key",
  };
  // Said plainly, naming the method, and with no false "looser" note: the
  // same method under a new definition is not a new way in.
  const redefinedNotes = [];
  const redefined = compareSpecs(FIXTURE, otherMethod, redefinedNotes).map(
    ({ where, message }) => `${where}: ${message}`,
  );
  const because =
    "the definition of the sign-in method platformKey changed in components.securitySchemes " +
    "(the spec's list of sign-in methods), so a caller signing in the way v1 described is now " +
    "refused (v1: scheme=bearer type=http; now: in=header name=X-Key type=apiKey)";
  assert.deepEqual(redefined, [`GET ${PATH}: ${because}`, `POST ${PATH}: ${because}`]);
  assert.deepEqual(redefinedNotes, []);
  const redefinedRun = run(FIXTURE, otherMethod);
  assert.equal(redefinedRun.status, 1);
  assert.doesNotMatch(redefinedRun.stdout, /Note:/);
  assert.doesNotMatch(redefinedRun.stderr, /stricter/);
  // An operation anyone could call now needs a sign-in.
  const open = changed((item) => {
    item.get.security = [];
  });
  const found = compareSpecs(open, FIXTURE).map(({ where, message }) => `${where}: ${message}`);
  assert.deepEqual(found, [
    `GET ${PATH}: the sign-in it needs is stricter: a caller using no sign-in is now refused (it now needs platformKey)`,
  ]);
});

test("the same sign-in written another way passes", () => {
  const after = structuredClone(FIXTURE);
  // Set once for the whole spec instead of on each operation, under a new name,
  // with words for people added and the scheme name in capitals.
  after.components.securitySchemes = {
    partnerKey: { type: "http", scheme: "Bearer", bearerFormat: "opaque", description: "A key" },
  };
  after.security = [{ partnerKey: [] }];
  delete after.paths[PATH].get.security;
  delete after.paths[PATH].post.security;
  const notes = [];
  assert.deepEqual(compareSpecs(FIXTURE, after, notes), []);
  assert.deepEqual(notes, []);
});

test("a looser sign-in passes, with a note for the reviewer", () => {
  const notes = [];
  const after = changed((item) => {
    item.get.security = [];
    item.post.security = [{ platformKey: [] }, {}];
  });
  assert.deepEqual(compareSpecs(FIXTURE, after, notes), []);
  assert.deepEqual(
    notes.map(({ where, message }) => `${where}: ${message}`),
    [
      `GET ${PATH}: the sign-in it needs is looser: a caller using no sign-in is now accepted (v1 needed platformKey). This does not break partners, but check that opening it up was meant`,
      `POST ${PATH}: the sign-in it needs is looser: a caller using no sign-in is now accepted (v1 needed platformKey). This does not break partners, but check that opening it up was meant`,
    ],
  );
  // Run locally (not in GitHub Actions): the plain note only.
  const result = run(FIXTURE, after, [], { GITHUB_ACTIONS: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(`Note: GET ${escape(PATH)}: the sign-in it needs is looser`),
  );
  assert.doesNotMatch(result.stdout, /::warning/);
});

test("in GitHub Actions a looser sign-in is also a warning on the checks page", () => {
  const after = changed((item) => {
    item.get.security = [];
  });
  const result = run(FIXTURE, after, [], { GITHUB_ACTIONS: "true" });
  // Still a pass: the warning does not change the exit code.
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split("\n");
  assert.ok(
    lines.some((line) => line.startsWith(`Note: GET ${PATH}: the sign-in it needs is looser`)),
  );
  assert.ok(
    lines.includes(
      `::warning title=Looser sign-in on the partner API::GET ${PATH}: the sign-in it needs is ` +
        "looser: a caller using no sign-in is now accepted (v1 needed platformKey). This does " +
        "not break partners, but check that opening it up was meant.",
    ),
    result.stdout,
  );
  // A breaking change still fails in GitHub Actions, with exit code 1.
  const broken = run(
    FIXTURE,
    changed((item) => delete item.post),
    [],
    { GITHUB_ACTIONS: "true" },
  );
  assert.equal(broken.status, 1);
});

test("a GitHub Actions warning escapes what would end or split its line", () => {
  // In the title a colon or comma would end it; in the message a line break
  // would split it, and % starts GitHub's own escapes.
  assert.equal(
    actionsWarning("Sign-in: looser, check", "GET /a: 100% open,\nreally\r"),
    "::warning title=Sign-in%3A looser%2C check::GET /a: 100%25 open,%0Areally%0D",
  );
  // End to end: a route whose path holds % and a line break stays on one line.
  const odd = "/public/v1/odd%path\nnext";
  const before = structuredClone(FIXTURE);
  before.paths = { [odd]: structuredClone(FIXTURE.paths[PATH]) };
  const after = structuredClone(before);
  after.paths[odd].get.security = [];
  const result = run(before, after, [], { GITHUB_ACTIONS: "true" });
  assert.equal(result.status, 0, result.stderr);
  const warnings = result.stdout.split("\n").filter((line) => line.startsWith("::warning"));
  assert.equal(warnings.length, 1, result.stdout);
  assert.match(warnings[0], /GET \/public\/v1\/odd%25path%0Anext: the sign-in it needs is looser/);
});

/**
 * Specs for a sign-in method `pk` that keeps its name but is redefined: a key
 * in the X-Old header in v1, in the X-New header now. `getUsesPkNow` lets GET
 * accept pk too (v1 GET accepted only platformKey); `postUsesPk` makes POST
 * use pk in both versions.
 */
function redefinedPk({ postUsesPk }) {
  const before = structuredClone(FIXTURE);
  before.components.securitySchemes.pk = { type: "apiKey", in: "header", name: "X-Old" };
  if (postUsesPk) before.paths[PATH].post.security = [{ pk: [] }];
  const after = structuredClone(before);
  after.components.securitySchemes.pk = { type: "apiKey", in: "header", name: "X-New" };
  after.paths[PATH].get.security = [{ platformKey: [] }, { pk: [] }];
  return { before, after };
}

const PK_REDEFINED =
  "the definition of the sign-in method pk changed in components.securitySchemes " +
  "(the spec's list of sign-in methods), so a caller signing in the way v1 described is now " +
  "refused (v1: in=header name=X-Old type=apiKey; now: in=header name=X-New type=apiKey)";
const GET_PK_LOOSER =
  `GET ${PATH}: the sign-in it needs is looser: a caller using pk is now accepted ` +
  "(v1 needed platformKey). This does not break partners, but check that opening it up was meant";

test("a redefined method that a route did not accept in v1 still gets a looser note", () => {
  // Only GET uses pk, and only now: a new way in, not a redefinition here.
  const one = redefinedPk({ postUsesPk: false });
  const notesOne = [];
  assert.deepEqual(compareSpecs(one.before, one.after, notesOne), []);
  assert.deepEqual(
    notesOne.map(({ where, message }) => `${where}: ${message}`),
    [GET_PK_LOOSER],
  );
  // POST used pk in v1 too: POST's redefinition is breaking, and GET's note stays.
  const two = redefinedPk({ postUsesPk: true });
  const notesTwo = [];
  assert.deepEqual(
    compareSpecs(two.before, two.after, notesTwo).map(
      ({ where, message }) => `${where}: ${message}`,
    ),
    [`POST ${PATH}: ${PK_REDEFINED}`],
  );
  assert.deepEqual(
    notesTwo.map(({ where, message }) => `${where}: ${message}`),
    [GET_PK_LOOSER],
  );
});

test("a redefined method is reported once per route, even in two alternatives", () => {
  const { before, after } = redefinedPk({ postUsesPk: false });
  before.paths[PATH].get.security = [{ pk: [] }, { pk: ["read"] }];
  after.paths[PATH].get.security = [{ pk: [] }];
  const notes = [];
  assert.deepEqual(
    compareSpecs(before, after, notes).map(({ where, message }) => `${where}: ${message}`),
    [`GET ${PATH}: ${PK_REDEFINED}`],
  );
  assert.deepEqual(notes, []);
});

test("a stricter scope beside a redefined method is reported as well", () => {
  const { before, after } = redefinedPk({ postUsesPk: false });
  before.paths[PATH].get.security = [{ pk: [], platformKey: [] }];
  after.paths[PATH].get.security = [{ pk: [], platformKey: ["read"] }];
  assert.deepEqual(
    compareSpecs(before, after).map(({ where, message }) => `${where}: ${message}`),
    [
      `GET ${PATH}: ${PK_REDEFINED}`,
      `GET ${PATH}: the sign-in it needs is stricter: a caller using pk together with ` +
        "platformKey is now refused (it now needs pk together with platformKey with the scope(s) read)",
    ],
  );
});

// Rule 7: fewer allowed key names (propertyNames) in a request.
test("a stricter rule for a request field's key names is breaking", () => {
  assertOne(
    changed((item) => {
      postBody(item).properties.metadata.propertyNames = { type: "string", maxLength: 40 };
    }),
    "POST",
    /: request field metadata \(its key names\) lowered its maximum length from none to 40$/,
  );
  assertOne(
    changed((item) => {
      postBody(item).properties.metadata.propertyNames = { enum: ["source", "campaign"] };
    }),
    "POST",
    /: request field metadata \(its key names\) now accepts only "source", "campaign"$/,
  );
  const before = changed((item) => {
    postBody(item).properties.metadata.propertyNames = { pattern: "^[a-z]+$" };
  });
  const after = changed((item) => {
    postBody(item).properties.metadata.propertyNames = { pattern: "^[a-z]{1,8}$" };
  });
  assert.equal(compareSpecs(before, after).length, 1);
});

// Rule 8: a response list that no longer describes its entries.
test("a response list whose items schema was removed is breaking", () => {
  assertOne(
    changed((item) => delete getResponse(item).properties.turns.items),
    "GET",
    /status 200: response field turns no longer describes its entries \(its items schema was removed\), so they could now be anything$/,
  );
});

test("additive changes pass", () => {
  const after = changed((item) => {
    // A new optional request field and a new optional parameter.
    item.post.requestBody.content["application/json"].schema.properties.reason = {
      type: "string",
    };
    item.get.parameters.push({ name: "page", in: "query", schema: { type: "integer" } });
    // New response fields, a new enum value, a new status code.
    getResponse(item).properties.priority = { type: "string" };
    getResponse(item).properties.turns.items.properties.intent = { type: "string" };
    getResponse(item).properties.status.enum.push("with_person");
    item.get.responses[202] = { description: "Accepted" };
    // Looser request limits and a wider request type.
    postBody(item).properties.id.maxLength = 512;
    postBody(item).properties.channel.enum.push("api");
    postBody(item).properties.amount = { type: "number", exclusiveMinimum: 0 };
    // Key names: stating that they are strings narrows nothing; a response's
    // rule for key names may change freely.
    postBody(item).properties.metadata.propertyNames = { type: "string" };
    getResponse(item).properties.labels = { type: "object", propertyNames: { maxLength: 8 } };
    // A renamed path parameter is the same route to a caller.
    item.put = { responses: { 200: { description: "Success" } } };
  });
  after.paths["/public/v1/things/{thing_id}"] = after.paths[PATH];
  delete after.paths[PATH];
  after.paths["/public/v1/other"] = { get: { responses: { 200: { description: "Success" } } } };
  assert.deepEqual(problems(after), []);
});

test("a keyword the check does not understand stops it instead of passing", () => {
  const after = changed((item) => {
    postBody(item).properties.channel = { oneOf: [{ type: "string" }] };
  });
  assert.throws(() => compareSpecs(FIXTURE, after), UnsupportedSpecError);
  const withRef = changed((item) => {
    postBody(item).properties.metadata = { $ref: "#/components/schemas/Metadata" };
  });
  assert.throws(() => compareSpecs(FIXTURE, withRef), /\$ref/);
});

test("an OpenAPI key the check does not read stops it instead of passing", () => {
  const cases = [
    [(item) => (item.get.callbacks = {}), /GET .*the key "callbacks" in an operation/],
    [(item) => (item.get["x-rate-limit"] = 10), /the key "x-rate-limit" in an operation/],
    [(item) => (item.parameters = []), /the key "parameters" in a path/],
    [(item) => (item.get.parameters[1].style = "form"), /the key "style" in a parameter/],
    [(item) => (item.get.responses[200].headers = {}), /the key "headers" in a response/],
    [
      (item) => (item.post.requestBody.content["application/json"].encoding = {}),
      /the key "encoding" in a content type/,
    ],
  ];
  for (const [edit, pattern] of cases) {
    const after = changed(edit);
    assert.throws(() => compareSpecs(FIXTURE, after), UnsupportedSpecError);
    assert.throws(() => compareSpecs(FIXTURE, after), pattern);
    // In the baseline too, so a key cannot hide by being removed.
    assert.throws(() => compareSpecs(after, FIXTURE), pattern);
  }
  assert.throws(
    () => compareSpecs(FIXTURE, { ...structuredClone(FIXTURE), webhooks: {} }),
    /the key "webhooks" in the spec/,
  );
  const unknownMethod = changed((item) => (item.get.security = [{ nobody: [] }]));
  assert.throws(() => compareSpecs(FIXTURE, unknownMethod), /nobody is not defined/);

  const result = run(
    FIXTURE,
    changed((item) => (item.get.callbacks = {})),
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot check: .*"callbacks"/);
});

/** Runs the command line on two specs written to a temporary folder. */
function run(before, after, extra = [], env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "api-compat-"));
  try {
    const baseline = join(dir, "baseline.json");
    const current = join(dir, "current.json");
    writeFileSync(baseline, typeof before === "string" ? before : JSON.stringify(before));
    writeFileSync(current, typeof after === "string" ? after : JSON.stringify(after));
    return spawnSync(
      process.execPath,
      [SCRIPT, "--baseline", baseline, `--current=${current}`, ...extra],
      { encoding: "utf8", env: { ...process.env, ...env } },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the command exits 0 when compatible, 1 with each change listed, 2 on bad input", () => {
  const ok = run(FIXTURE, FIXTURE);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /passed.*\(1 paths, 2 operations\)/);

  const broken = changed((item) => {
    delete item.post;
    delete getResponse(item).properties.id;
  });
  const failed = run(FIXTURE, broken);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /2 breaking change\(s\)/);
  assert.match(failed.stderr, new RegExp(`- GET ${escape(PATH)}: status 200: response field id`));
  assert.match(failed.stderr, new RegExp(`- POST ${escape(PATH)}: the method was removed`));
  assert.match(failed.stderr, /docs\/api-baselines\/README\.md/);

  assert.equal(run(FIXTURE, "{not json").status, 2);
  assert.equal(run(FIXTURE, FIXTURE, ["--surprise"]).status, 2);
  const unsupported = run(FIXTURE, {
    paths: { [PATH]: { get: { responses: { 200: { $ref: "x" } } } } },
  });
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stderr, /cannot check/);
});

test("the command with no arguments checks today's spec against the v1 baseline", () => {
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /docs\/api-baselines\/public-api\.v1\.openapi\.json \(7 paths/);
});

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
