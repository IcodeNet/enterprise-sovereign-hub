import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { buildApp } from "../server.js";
import { LOG_REDACT_PATHS, REDACTED, withLogRedaction } from "./log-redaction.js";

/** A logger option that writes each line into an array, so a test can read what was logged. */
function capture() {
  const lines: string[] = [];
  const stream = {
    write: (line: string) => void lines.push(line),
  } as unknown as NodeJS.WritableStream;
  return { lines, option: { level: "trace", stream } };
}

const CREDENTIALS = [
  "bearer-secret-1",
  "cookie-secret-2",
  "set-cookie-secret-3",
  "api-key-secret-4",
  "v1=signature-secret-5",
  "body-secret-6",
  "body-api-key-7",
  "body-client-secret-8",
  "body-refresh-9",
];

function logEverything(log: { info: (obj: object, msg: string) => void }) {
  log.info(
    {
      // Fastify's own request serializer drops headers from `req`; a log call
      // that passes headers under another name is what the list guards.
      request: {
        method: "POST",
        url: "/v1/records",
        headers: {
          authorization: "Bearer bearer-secret-1",
          cookie: "session=cookie-secret-2",
          "x-api-key": "api-key-secret-4",
          "eunomia-signature": "v1=signature-secret-5",
          "content-type": "application/json",
        },
      },
      response: { statusCode: 200, headers: { "set-cookie": "session=set-cookie-secret-3" } },
    },
    "request with headers",
  );
  log.info(
    {
      body: {
        secret: "body-secret-6",
        apiKey: "body-api-key-7",
        client_secret: "body-client-secret-8",
        refresh_token: "body-refresh-9",
        customerRef: "cust-001",
      },
    },
    "request body",
  );
}

test("the API logger replaces credential headers and body fields with [redacted]", async () => {
  const { lines, option } = capture();
  const app = Fastify({ logger: withLogRedaction(option) });
  await app.ready();
  logEverything(app.log);
  await app.close();
  const output = lines.join("\n");
  for (const credential of CREDENTIALS) assert.doesNotMatch(output, new RegExp(credential));
  const [headersLine, bodyLine] = lines.map((line) => JSON.parse(line)).filter((row) => row.msg);
  assert.equal(headersLine.request.headers.authorization, REDACTED);
  assert.equal(headersLine.request.headers["eunomia-signature"], REDACTED);
  assert.equal(headersLine.response.headers["set-cookie"], REDACTED);
  // What is not a credential stays readable, so the log still helps.
  assert.equal(headersLine.request.headers["content-type"], "application/json");
  assert.equal(headersLine.request.url, "/v1/records");
  assert.equal(bodyLine.body.customerRef, "cust-001");
  assert.equal(bodyLine.body.apiKey, REDACTED);
});

test("buildApp's logger carries the redaction list", async () => {
  const { lines, option } = capture();
  const app = buildApp({ logger: option });
  await app.ready();
  logEverything(app.log);
  await app.close();
  const output = lines.join("\n");
  for (const credential of CREDENTIALS) assert.doesNotMatch(output, new RegExp(credential));
  assert.match(output, /\[redacted\]/);
});

test("withLogRedaction keeps a disabled logger off and keeps a given level", () => {
  assert.equal(withLogRedaction(false), false);
  assert.deepEqual(withLogRedaction(true), {
    redact: { paths: [...LOG_REDACT_PATHS], censor: REDACTED },
  });
  const option = withLogRedaction({ level: "warn" });
  assert.ok(typeof option === "object");
  assert.equal(option.level, "warn");
  assert.ok(LOG_REDACT_PATHS.includes('req.headers["eunomia-signature"]'));
  assert.ok(LOG_REDACT_PATHS.includes('req.headers["x-api-key"]'));
});
