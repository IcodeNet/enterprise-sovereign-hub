import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  ERROR_SOURCES,
  errorSitesIn,
  exampleWriteIds,
  renderPublicApiReference,
  writeIdRule,
} from "./public-api-reference.js";

const committed = resolve(import.meta.dirname, "../../../../docs/public-api-reference.md");

test("the committed partner API reference is what the code renders", async () => {
  assert.equal(
    readFileSync(committed, "utf8"),
    await renderPublicApiReference(),
    "docs/public-api-reference.md is out of date: run `pnpm --filter @eunomia/api public-api-reference`.",
  );
});

test("error replies are read with their status, code and every message they can show", () => {
  const source = [
    "export function sendPublicError(reply, status, code, message) {}",
    'sendPublicError(reply, 404, "not_found", "No such route.");',
    "return sendPublicError(",
    "  reply,",
    "  409,",
    '  "failed_precondition",',
    '  conversation.status === "finished"',
    '    ? "The conversation has finished."',
    '    : "It is with a person.",',
    "  { write: view(outcome) },",
    ");",
    'sendPublicError(reply, 403, "permission_denied", `This route needs a ${scope} key.`);',
  ].join("\n");
  assert.deepEqual(errorSitesIn(source, "x.ts"), [
    { status: 404, code: "not_found", messages: ["No such route."], where: "x.ts:2" },
    {
      status: 409,
      code: "failed_precondition",
      messages: ["The conversation has finished.", "It is with a person."],
      where: "x.ts:3",
    },
    {
      status: 403,
      code: "permission_denied",
      messages: ["This route needs a {scope} key."],
      where: "x.ts:12",
    },
  ]);
});

test("an error reply the reference cannot read fails, rather than going missing", () => {
  assert.throws(
    () => errorSitesIn("sendPublicError(reply, status, code, words);", "y.ts"),
    /y\.ts:1: a sendPublicError call the reference cannot read/,
  );
});

test("the reference reads every error reply in its source files", () => {
  for (const file of ["platform/authenticate.ts", "routes/public-api.ts"]) {
    const source = readFileSync(resolve(import.meta.dirname, "..", file), "utf8");
    const calls = source.match(/sendPublicError\(/g)?.length ?? 0;
    assert.equal(
      errorSitesIn(source, file).length,
      calls - (/function sendPublicError/.test(source) ? 1 : 0),
    );
  }
});

test("a commented-out call is not a reply, and a comment's apostrophe does not break reading", () => {
  const source = [
    '// sendPublicError(reply, 400, "invalid_argument", "Old words.");',
    '/* sendPublicError(reply, 500, "internal", "Older words."); */',
    "sendPublicError(",
    "  reply,",
    "  // the customer's id is not checked here",
    "  404,",
    '  "not_found",',
    '  "No such route.",',
    ");",
  ].join("\n");
  assert.deepEqual(errorSitesIn(source, "c.ts"), [
    { status: 404, code: "not_found", messages: ["No such route."], where: "c.ts:3" },
  ]);
});

test("words joined with + are refused, not split into two messages", () => {
  assert.throws(
    () =>
      errorSitesIn(
        'sendPublicError(reply, 400, "invalid_argument", "The request " + "is not valid.");',
        "p.ts",
      ),
    /p\.ts:1: a sendPublicError call the reference cannot read/,
  );
});

test("example write ids are read from paths and write_id fields and checked with the routes' rule", () => {
  const uuid = writeIdRule(readFileSync(resolve(import.meta.dirname, "public-api.ts"), "utf8"));
  assert.deepEqual(
    exampleWriteIds("/public/v1/writes/w-1/confirm", { write_request: { write_id: "w-2" } }),
    ["w-1", "w-2"],
  );
  assert.equal(uuid.test("w-1"), false);
  assert.equal(uuid.test("5b0c1e9a-3f2d-4c7e-9a14-2d6f8b3e7c51"), true);
});

test("only the files the reference reads send public error replies", () => {
  const src = resolve(import.meta.dirname, "..");
  const callers = (readdirSync(src, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter((file) => /sendPublicError\(/.test(readFileSync(resolve(src, file), "utf8")))
    .map((file) => `apps/api/src/${file.split("\\").join("/")}`)
    .filter((file) => file !== "apps/api/src/platform/errors.ts")
    .sort();
  assert.deepEqual(callers, [...ERROR_SOURCES].sort());
});
