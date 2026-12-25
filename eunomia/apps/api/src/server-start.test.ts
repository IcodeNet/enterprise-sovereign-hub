/**
 * The API's start, in order (E03, doc 24 gap G8): with a database address the
 * installation check runs first, and a refused check means the server is never
 * built, because building creates and upgrades the stores' tables in another
 * installation's database. Offline: every part of the start is a stand-in that
 * records when it ran.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  buildApp,
  defaultStartDependencies,
  type StartDependencies,
  startServer,
} from "./server.js";
import {
  claimDatabaseAtStart,
  InstallationMismatchError,
  type ClaimAtStartOptions,
} from "./shared/installation-record.js";

/** Stand-ins for every part of the start; `steps` records the order they ran in. */
function recordingStart(env: NodeJS.ProcessEnv, claimOutcome: "passes" | Error = "passes") {
  const steps: string[] = [];
  const claims: ClaimAtStartOptions[] = [];
  const exits: number[] = [];
  const fatal: unknown[] = [];
  const quiet = { info: () => {}, warn: () => {}, error: () => {} };
  const deps: StartDependencies = {
    env,
    claim: async (options) => {
      steps.push("claim");
      claims.push(options);
      if (claimOutcome !== "passes") throw claimOutcome;
    },
    build: () => {
      steps.push("build");
      return {
        close: async () => undefined,
        listen: async () => {
          steps.push("listen");
        },
        log: quiet,
      };
    },
    stopOnSignals: () => {
      steps.push("stopOnSignals");
    },
    signals: new EventEmitter(),
    exit: (code) => {
      steps.push(`exit ${code}`);
      exits.push(code);
    },
    reportFatal: (error) => {
      steps.push("reportFatal");
      fatal.push(error);
    },
    log: quiet,
  };
  return { deps, steps, claims, exits, fatal };
}

const DATABASE = "postgres://eunomia:not-a-real-password@127.0.0.1:5432/eunomia";

test("start: a refused check reports it and exits with code 1, and the server is never built", async () => {
  const refusal = new InstallationMismatchError("tidewell", {
    id: "brookfield",
    source: "EUNOMIA_INSTALLATION",
  });
  const run = recordingStart({ EUNOMIA_DATABASE_URL: DATABASE, PORT: "0" }, refusal);
  await startServer(run.deps);
  assert.deepEqual(run.steps, ["claim", "reportFatal", "exit 1"]);
  assert.deepEqual(run.exits, [1]);
  assert.equal(run.fatal[0], refusal);
});

test("start: a passing check runs before the server is built, then it listens", async () => {
  const env = { EUNOMIA_DATABASE_URL: `  ${DATABASE}  `, PORT: "0" };
  const run = recordingStart(env);
  await startServer(run.deps);
  assert.deepEqual(run.steps, ["claim", "build", "stopOnSignals", "listen"]);
  assert.equal(run.claims[0]?.databaseUrl, DATABASE, "the address is passed trimmed");
  assert.equal(run.claims[0]?.env, env, "the check reads the same settings");
  assert.deepEqual(run.exits, []);
});

test("start: without a database address there is nothing to check", async () => {
  for (const env of [{ PORT: "0" }, { EUNOMIA_DATABASE_URL: "   ", PORT: "0" }]) {
    const run = recordingStart(env);
    await startServer(run.deps);
    assert.deepEqual(run.steps, ["build", "stopOnSignals", "listen"]);
  }
});

test("start: run as a program, the start uses the real check and the real buildApp", () => {
  const deps = defaultStartDependencies();
  assert.equal(deps.claim, claimDatabaseAtStart);
  assert.equal(deps.build, buildApp);
  assert.equal(deps.env, process.env);
});

test("start: a refusal is reported as its plain message, without a stack", (t) => {
  const printed: unknown[] = [];
  t.mock.method(console, "error", (value: unknown) => printed.push(value));
  const refusal = new InstallationMismatchError("tidewell", {
    id: "brookfield",
    source: "EUNOMIA_INSTALLATION",
  });
  defaultStartDependencies().reportFatal(refusal);
  assert.deepEqual(printed, [refusal.message]);
});
