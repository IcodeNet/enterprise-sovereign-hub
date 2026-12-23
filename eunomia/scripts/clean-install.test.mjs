/**
 * The pure parts of scripts/clean-install.mjs: the command line, the
 * environment passed to the commands it starts, and how it reads what
 * `platform-key create`, /ready and the partner example answer. The check
 * itself (a fresh checkout, an install, a build, a database and the API) is
 * not run here; "Eunomia checks" runs it as its own step.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILD_ARGS,
  CHECK_CUSTOMER_ID,
  INSTALL_ARGS,
  checkExampleOutput,
  childEnvironment,
  parseArgs,
  parseCreatedKey,
  readyProblems,
  renderSummary,
  seconds,
} from "./clean-install.mjs";

test("with no options it checks the current commit and finds PostgreSQL itself", () => {
  assert.deepEqual(parseArgs([]), { ref: "HEAD", pgBinDir: null, help: false });
});

test("options are read; unknown options and missing values are refused", () => {
  assert.deepEqual(parseArgs(["--ref", "main", "--pg-bin", "/usr/lib/postgresql/16/bin"]), {
    ref: "main",
    pgBinDir: "/usr/lib/postgresql/16/bin",
    help: false,
  });
  assert.equal(parseArgs(["-h"]).help, true);
  assert.throws(() => parseArgs(["--database-url", "postgres://x"]), /unknown option/);
  assert.throws(() => parseArgs(["--ref"]), /--ref needs a value/);
  assert.throws(() => parseArgs(["--ref", "--help"]), /--ref needs a value/);
  assert.throws(() => parseArgs(["--pg-bin", " "]), /--pg-bin needs a value/);
});

test("the install never changes the lockfile, and the build is the README's", () => {
  assert.deepEqual(INSTALL_ARGS, ["install", "--frozen-lockfile"]);
  assert.deepEqual(BUILD_ARGS, ["build"]);
  assert.equal(CHECK_CUSTOMER_ID, "customer-001");
});

test("commands get no database address and empty model keys, whatever the shell has", () => {
  const env = childEnvironment(
    {
      PATH: "/bin",
      HOME: "/home/me",
      EUNOMIA_DATABASE_URL: "postgres://dev@127.0.0.1:5433/eunomia",
      DATABASE_URL: "postgres://dev@127.0.0.1:5433/eunomia",
      PGPORT: "5433",
      PGHOST: "127.0.0.1",
      NODE_OPTIONS: "--require ./something.js",
      OPENAI_API_KEY: "sk-not-real",
      EUNOMIA_INSTALLATION: "eunomia",
    },
    { EUNOMIA_DATABASE_URL: "postgres://throwaway@127.0.0.1:40000/postgres" },
  );
  assert.equal(env.PATH, "/bin");
  assert.equal(env.HOME, "/home/me");
  assert.equal(env.EUNOMIA_INSTALLATION, "eunomia");
  assert.equal(env.EUNOMIA_DATABASE_URL, "postgres://throwaway@127.0.0.1:40000/postgres");
  for (const name of ["DATABASE_URL", "PGPORT", "PGHOST", "NODE_OPTIONS"]) {
    assert.equal(name in env, false, name);
  }
  for (const name of ["OPENAI_API_KEY", "AZURE_OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
    assert.equal(env[name], "", name);
  }
  assert.equal("EUNOMIA_DATABASE_URL" in childEnvironment({ EUNOMIA_DATABASE_URL: "x" }), false);
});

test("the key id and secret are read from what platform-key create prints", () => {
  const stdout = [
    "Key id: 2f7908bf-318c-4dc0-9367-788809b3ea8c",
    "Secret (shown once, store it now): not-a-real-secret",
    "Partner: clean-install-check",
  ].join("\n");
  assert.deepEqual(parseCreatedKey(stdout), {
    keyId: "2f7908bf-318c-4dc0-9367-788809b3ea8c",
    secret: "not-a-real-secret",
  });
});

test("output in another form is refused without repeating it (it may hold the secret)", () => {
  const stdout = "Key id: abc\nSecret: not-a-real-secret\n";
  assert.throws(
    () => parseCreatedKey(stdout),
    (error) => /expected form/.test(error.message) && !error.message.includes("not-a-real-secret"),
  );
});

test("/ready must say ready with all three stores in the database", () => {
  const checks = {
    auditStore: "ok (database)",
    approvalStore: "ok (database)",
    traceStore: "ok (database)",
  };
  assert.deepEqual(readyProblems({ ready: true, checks }), []);
  assert.deepEqual(readyProblems({ ready: false, checks }), ["/ready did not say ready: true"]);
  assert.deepEqual(readyProblems({ ready: true, checks: { ...checks, traceStore: "ok (file)" } }), [
    '/ready\'s traceStore is "ok (file)", not ok in the database',
  ]);
  assert.deepEqual(readyProblems({ ready: true, checks: { auditStore: "ok (database)" } }), [
    '/ready\'s approvalStore is "missing", not ok in the database',
    '/ready\'s traceStore is "missing", not ok in the database',
  ]);
  assert.deepEqual(readyProblems(null), ["/ready did not answer JSON"]);
});

test("the example passes only with a served reply and a trace id", () => {
  const served = "outcome: reply_served | intent: products\nThe product list\ntrace id: t-123\n";
  assert.deepEqual(checkExampleOutput(served), {
    outcome: "reply_served",
    intent: "products",
    traceId: "t-123",
  });
  assert.throws(
    () => checkExampleOutput(served.replace("reply_served", "policy_denied")),
    /"policy_denied", not reply_served/,
  );
  assert.throws(
    () => checkExampleOutput("outcome: reply_served | intent: products\n"),
    /no "trace id/,
  );
  assert.throws(() => checkExampleOutput("500 internal: oops\n"), /no "outcome/);
});

test("the summary lists each step's time and the total", () => {
  assert.equal(seconds(24_349), "24.3 s");
  assert.equal(seconds(40), "0.0 s");
  const summary = renderSummary({
    steps: [
      { name: "pnpm install --frozen-lockfile", ms: 2_100 },
      { name: "pnpm build", ms: 24_300 },
    ],
    commit: "abc123",
    conditions: "Node.js 22",
  });
  assert.match(summary, /\| pnpm install --frozen-lockfile \| 2\.1 s \|/);
  assert.match(summary, /\| \*\*Total\*\* \| \*\*26\.4 s\*\* \|/);
  assert.match(summary, /Commit abc123, checked out fresh; Node\.js 22\./);
});
