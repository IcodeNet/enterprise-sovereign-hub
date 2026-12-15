import assert from "node:assert/strict";
import test from "node:test";
import Fastify, { type FastifyBaseLogger } from "fastify";
import { buildApp } from "../server.js";
import {
  LOG_REDACT_PATHS,
  REDACTED,
  redactError,
  redactLogObject,
  withLogRedaction,
} from "./log-redaction.js";
import { isMaskedKey } from "./trace-mask.js";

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
  const defaults = withLogRedaction(true);
  assert.ok(typeof defaults === "object");
  assert.deepEqual(defaults.redact, { paths: [...LOG_REDACT_PATHS], censor: REDACTED });
  assert.equal(defaults.formatters?.log, redactLogObject);
  assert.equal(defaults.formatters?.bindings, redactLogObject);
  assert.equal(defaults.serializers?.err, redactError);
  assert.equal(typeof defaults.hooks?.logMethod, "function");
  assert.equal(typeof defaults.onChild, "function");
  const option = withLogRedaction({ level: "warn" });
  assert.ok(typeof option === "object");
  assert.equal(option.level, "warn");
  assert.ok(LOG_REDACT_PATHS.includes('req.headers["eunomia-signature"]'));
  assert.ok(LOG_REDACT_PATHS.includes('req.headers["x-api-key"]'));
});

/** Logs each object through a Fastify logger with redaction and returns the parsed lines. */
async function logged(...objects: object[]): Promise<Array<Record<string, any>>> {
  return loggedWith((log) => {
    for (const object of objects) log.info(object, "logged");
  });
}

type TestLogger = FastifyBaseLogger;

/** Runs `write` against a Fastify logger with redaction and returns the parsed lines whose message starts "logged". */
async function loggedWith(write: (log: TestLogger) => void): Promise<Array<Record<string, any>>> {
  const { lines, option } = capture();
  const app = Fastify({ logger: withLogRedaction(option) });
  await app.ready();
  write(app.log);
  await app.close();
  return lines
    .map((line) => JSON.parse(line))
    .filter((row) => String(row.msg).startsWith("logged"));
}

test("the logger hides credential fields at any depth and in any case, as the trace mask does", async () => {
  const [line] = await logged({
    outbound: {
      // A hand-built header object keeps the capital A.
      headers: { Authorization: "Bearer cap-a-secret-1" },
      channel: { channelSecret: "channel-secret-2" },
    },
    keys: { privateKey: "private-key-secret-3", passphrase: "passphrase-secret-4" },
    a: { b: { c: { token: "deep-token-secret-5" } } },
    list: [{ nested: [{ API_KEY: "list-key-secret-6" }] }],
  });
  const output = JSON.stringify(line);
  for (const secret of [
    "cap-a",
    "channel-secret",
    "private-key",
    "passphrase-secret",
    "deep-token",
    "list-key",
  ]) {
    assert.doesNotMatch(output, new RegExp(secret));
  }
  assert.equal(line.outbound.headers.Authorization, REDACTED);
  assert.equal(line.outbound.channel.channelSecret, REDACTED);
  assert.equal(line.keys.privateKey, REDACTED);
  assert.equal(line.keys.passphrase, REDACTED);
  assert.equal(line.a.b.c.token, REDACTED);
  assert.equal(line.list[0].nested[0].API_KEY, REDACTED);
});

test("fields the trace mask leaves readable stay readable in the log", async () => {
  const usage = {
    totalTokens: 1234,
    idempotencyKey: "idem-1",
    keyId: "key-7",
    publicKey: "pk-abc",
  };
  const [line] = await logged({ run: { usage, customerRef: "cust-001" } });
  assert.deepEqual(line.run.usage, usage);
  assert.equal(line.run.customerRef, "cust-001");
});

test("an object with nothing to hide is passed on as the same object, not a copy", () => {
  const object = { run: { usage: { totalTokens: 3 }, steps: [{ name: "lookup" }] } };
  assert.equal(redactLogObject(object), object);
  const withSecret = { run: { usage: { totalTokens: 3 }, auth: { token: "t-1" } } };
  const redacted = redactLogObject(withSecret) as typeof withSecret;
  assert.notEqual(redacted, withSecret);
  assert.equal(redacted.run.auth.token, REDACTED);
  // The caller's object is not changed, and the untouched branch is shared, not copied.
  assert.equal(withSecret.run.auth.token, "t-1");
  assert.equal(redacted.run.usage, withSecret.run.usage);
});

test("an error's own fields are hidden too, and its type and message are kept", async () => {
  const error = Object.assign(new Error("platform call failed"), {
    config: { headers: { Authorization: "Bearer err-secret-1" } },
    clientSecret: "err-secret-2",
  });
  const [line] = await logged({ err: error });
  assert.doesNotMatch(JSON.stringify(line), /err-secret/);
  assert.equal(line.err.type, "Error");
  assert.equal(line.err.message, "platform call failed");
  assert.equal(line.err.config.headers.Authorization, REDACTED);
  assert.equal(line.err.clientSecret, REDACTED);
  // An error inside another logged field is written as its own fields; those are checked too.
  const nested = Object.assign(new Error("retry failed"), {
    token: "nested-err-secret",
    attempt: 2,
  });
  const [nestedLine] = await logged({ retry: { lastError: nested } });
  assert.doesNotMatch(JSON.stringify(nestedLine), /nested-err-secret/);
  assert.equal(nestedLine.retry.lastError.token, REDACTED);
  assert.equal(nestedLine.retry.lastError.attempt, 2);
  // A plain object logged as `err` is not an error; pino passes it on, and its fields are checked.
  const plain = { code: "E_PLATFORM", token: "plain-err-secret" };
  const [plainLine] = await logged({ err: plain });
  assert.equal(plainLine.err.token, REDACTED);
  assert.equal(plainLine.err.code, "E_PLATFORM");
  assert.equal(plain.token, "plain-err-secret");
});

test("the logger and the trace mask agree on which field names are hidden", async () => {
  const names = [
    "authorization",
    "Authorization",
    "token",
    "access_token",
    "refreshToken",
    "secret",
    "client_secret",
    "channelSecret",
    "password",
    "passphrase",
    "apiKey",
    "x-api-key",
    "privateKey",
    "secretKey",
    "accessKey",
    "signature",
    "eunomia-signature",
    "cookie",
    "set-cookie",
    "credentials",
    "email",
    "phone",
    "totalTokens",
    "idempotencyKey",
    "keyId",
    "publicKey",
    "key",
    "customerRef",
    "amount",
  ];
  const [line] = await logged({
    nested: { deeper: Object.fromEntries(names.map((name) => [name, "v"])) },
  });
  for (const name of names) {
    const hidden = line.nested.deeper[name] === REDACTED;
    assert.equal(hidden, isMaskedKey(name), `log and trace mask disagree on ${name}`);
  }
  // The list covers both outcomes, so the agreement is not trivially true.
  assert.ok(names.some((name) => isMaskedKey(name)));
  assert.ok(names.some((name) => !isMaskedKey(name)));
});

test("fields bound to a child logger are hidden too, and other bound fields kept", async () => {
  const lines = await loggedWith((log) => {
    const child = log.child({
      apiKey: "child-key-secret",
      tenant: "t-1",
      nested: { Token: "child-token-secret" },
    });
    child.info("logged from child");
    child.child({ refreshToken: "grandchild-secret", step: 2 }).info("logged from grandchild");
  });
  const output = lines.map((line) => JSON.stringify(line)).join("\n");
  assert.doesNotMatch(output, /child-key-secret|child-token-secret|grandchild-secret/);
  assert.equal(lines[0].apiKey, REDACTED);
  assert.equal(lines[0].nested.Token, REDACTED);
  assert.equal(lines[0].tenant, "t-1");
  assert.equal(lines[1].refreshToken, REDACTED);
  assert.equal(lines[1].apiKey, REDACTED);
  assert.equal(lines[1].step, 2);
});

test("class instances are checked as JSON writes them, and toJSON objects keep working", async () => {
  class Cfg {
    host = "platform.example";
    token = "class-token-secret";
  }
  class Shaped {
    toJSON() {
      return { kind: "shaped", privateKey: "tojson-secret" };
    }
  }
  const when = new Date("2026-12-13T10:00:00.000Z");
  const url = new URL("https://platform.example/v1");
  const bytes = Buffer.from("abc");
  const [line] = await logged({ cfg: new Cfg(), shaped: new Shaped(), when, url, bytes });
  assert.doesNotMatch(JSON.stringify(line), /class-token-secret|tojson-secret/);
  assert.deepEqual(line.cfg, { host: "platform.example", token: REDACTED });
  assert.deepEqual(line.shaped, { kind: "shaped", privateKey: REDACTED });
  assert.equal(line.when, "2026-12-13T10:00:00.000Z");
  assert.equal(line.url, "https://platform.example/v1");
  assert.deepEqual(line.bytes, { type: "Buffer", data: [97, 98, 99] });
});

test("errors inside an AggregateError are checked", async () => {
  const inner = Object.assign(new Error("one failed"), { clientSecret: "aggregate-secret" });
  const error = new AggregateError([inner], "all failed");
  const [line] = await logged({ err: error });
  assert.doesNotMatch(JSON.stringify(line), /aggregate-secret/);
  assert.equal(line.err.aggregateErrors[0].clientSecret, REDACTED);
  assert.equal(line.err.aggregateErrors[0].message, "one failed");
});

test("a field whose getter throws is written as [unable to serialize] and the call succeeds", async () => {
  const broken = {};
  Object.defineProperty(broken, "status", {
    enumerable: true,
    get() {
      throw new Error("boom");
    },
  });
  const [line] = await logged({ broken, ok: { count: 1 }, token: "t" });
  assert.equal(line.broken, "[unable to serialize]");
  assert.deepEqual(line.ok, { count: 1 });
  assert.equal(line.token, REDACTED);
});

test("a circular object is written with [Circular] instead of repeating", async () => {
  const node: Record<string, unknown> = { name: "root", secret: "circ-secret" };
  node.self = node;
  node.children = [{ parent: node, label: "c1" }];
  const [line] = await logged({ node });
  assert.doesNotMatch(JSON.stringify(line), /circ-secret/);
  assert.equal(line.node.self, "[Circular]");
  assert.equal(line.node.children[0].parent, "[Circular]");
  assert.equal(line.node.children[0].label, "c1");
  // A clean circular object needs no copy beyond the cycle itself; the original is unchanged.
  assert.equal(node.secret, "circ-secret");
});

test("objects passed as message arguments (%j, %o) are checked too", async () => {
  const body = { password: "fmt-secret", user: "u-1" };
  const lines = await loggedWith((log) => {
    log.info("logged %j", body);
    log.info({ step: 1 }, "logged again %o", { nested: { accessToken: "fmt-secret-2" } });
    log.info("logged plain %s", "kept");
  });
  const output = lines.map((line) => line.msg).join("\n");
  assert.doesNotMatch(output, /fmt-secret/);
  assert.match(lines[0].msg, /"user":"u-1"/);
  assert.match(lines[0].msg, /\[redacted\]/);
  assert.equal(lines[1].step, 1);
  assert.equal(lines[2].msg, "logged plain kept");
  assert.equal(body.password, "fmt-secret");
});

// Ordinary log lines broke once: PR #81's wildcard header paths made a
// logged URL come out as "[unable to serialize ...]", and PR #86 fixed it by
// dropping those paths. This test sends real requests through Fastify, so the
// request and reply log lines Fastify writes itself are checked as written.
test("the fields every request log line needs stay readable: msg, reqId, url, statusCode, err.message", async () => {
  const { lines, option } = capture();
  const app = Fastify({ logger: withLogRedaction(option) });
  app.get("/v1/ok", async () => ({ ok: true }));
  app.get("/v1/fails", async () => {
    throw new Error("platform call failed");
  });
  await app.ready();
  const ok = await app.inject({
    method: "GET",
    url: "/v1/ok?page=2",
    headers: { authorization: "Bearer inject-secret-1" },
  });
  const failed = await app.inject({ method: "GET", url: "/v1/fails" });
  await app.close();
  assert.equal(ok.statusCode, 200);
  assert.equal(failed.statusCode, 500);
  const output = lines.join("\n");
  assert.doesNotMatch(output, /inject-secret|\[unable to serialize/);
  const rows = lines.map((line) => JSON.parse(line) as Record<string, any>);
  const incoming = rows.find(
    (row) => row.msg === "incoming request" && row.req.url === "/v1/ok?page=2",
  );
  const completed = rows.find(
    (row) => row.msg === "request completed" && row.res.statusCode === 200,
  );
  const errorLine = rows.find((row) => row.err !== undefined);
  assert.ok(incoming && completed && errorLine, "Fastify wrote its request, reply and error lines");
  // reqId ties a request's lines together; it must survive as the same readable value.
  assert.equal(typeof incoming.reqId, "string");
  assert.equal(completed.reqId, incoming.reqId);
  assert.equal(incoming.req.method, "GET");
  assert.equal(typeof completed.responseTime, "number");
  assert.equal(errorLine.err.message, "platform call failed");
  assert.equal(errorLine.err.type, "Error");
  assert.match(errorLine.err.stack, /platform call failed/);
  // None of these ordinary fields is replaced anywhere in the output.
  for (const row of rows) {
    for (const key of ["msg", "reqId", "level", "time"]) assert.notEqual(row[key], REDACTED, key);
  }
});
