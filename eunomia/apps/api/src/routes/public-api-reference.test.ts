import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { errorSitesIn, renderPublicApiReference } from "./public-api-reference.js";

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
