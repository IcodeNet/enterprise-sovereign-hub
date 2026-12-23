/**
 * The pure parts of scripts/clean-install.mjs: the command line, the
 * environment passed to the commands it starts, and how it reads what
 * `platform-key create`, /ready and the partner example answer, what it
 * reports once everything is stopped, and how a running command's whole
 * process tree is stopped (with a real `sh` and `sleep`, POSIX only). The
 * check itself (a fresh checkout, an install, a build, a database and the API)
 * is not run here; "Eunomia checks" runs it as its own step.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { asDatabaseUser, createCleanups, stuckDatabaseHint } from "./offline-harness.mjs";
import {
  BUILD_ARGS,
  CHECK_CUSTOMER_ID,
  INSTALL_ARGS,
  checkExampleOutput,
  childEnvironment,
  failureLine,
  finalReport,
  killGroupOnExit,
  parseArgs,
  parseCreatedKey,
  readyProblems,
  renderSummary,
  runCommand,
  seconds,
  signalGroup,
  stopCommandTree,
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

test("passed is said only when the teardown left nothing behind", () => {
  assert.deepEqual(finalReport({ checkPassed: true, teardownFailures: [] }), {
    message: "Clean-install check passed.",
    exitCode: 0,
  });
  const kept = finalReport({
    checkPassed: true,
    teardownFailures: ["Could not stop the throwaway database in /tmp/db: pg_ctl failed"],
  });
  assert.equal(kept.exitCode, 1);
  assert.match(kept.message, /^Teardown failed: one thing could not be stopped or removed/);
  assert.match(kept.message, /- Could not stop the throwaway database in \/tmp\/db/);
  assert.match(kept.message, /passed, but its teardown failed/);
  // A failed check stays failed, with or without teardown trouble, and never says passed.
  assert.deepEqual(finalReport({ checkPassed: false, teardownFailures: [] }), {
    message: "",
    exitCode: 1,
  });
  assert.doesNotMatch(
    finalReport({ checkPassed: false, teardownFailures: ["a", "b"] }).message,
    /passed/,
  );
});

test("the cleanups give back every stop that failed, and still run the others", async () => {
  const stopped = [];
  const cleanups = createCleanups();
  cleanups.add({ name: "the checkout", sync: () => stopped.push("checkout") });
  cleanups.add({
    name: "the database",
    sync: () => {
      throw new Error("pg_ctl stop failed");
    },
  });
  cleanups.add({ name: "a command", sync: () => {}, async: async () => stopped.push("command") });
  const errors = console.error;
  console.error = () => {};
  try {
    const failures = await cleanups.run();
    assert.deepEqual(failures, ["Could not stop the database: pg_ctl stop failed"]);
    // Newest first, so the checkout is removed last, after the command has stopped.
    assert.deepEqual(stopped, ["command", "checkout"]);
    // A second call waits for the first and gets the same answer; sync() then has nothing left.
    assert.deepEqual(await cleanups.run(), failures);
    assert.deepEqual(cleanups.sync(), []);
  } finally {
    console.error = errors;
  }
});

test("an entry added once the stop has begun is stopped at once, and add() throws", async () => {
  const stopped = [];
  const cleanups = createCleanups();
  cleanups.add({ name: "the checkout", sync: () => stopped.push("checkout") });
  assert.equal(cleanups.stopping, false);
  const failures = await cleanups.run();
  assert.equal(cleanups.stopping, true);
  // A SIGTERM arrived while the database was still being set up: its folder is
  // removed at once, and the caller is stopped before it starts the server.
  assert.throws(
    () => cleanups.add({ name: "the throwaway database", sync: () => stopped.push("database") }),
    /stopping: the throwaway database was stopped as soon as it was registered/,
  );
  assert.deepEqual(stopped, ["checkout", "database"]);
  // A late stop that fails joins the list run() gave back.
  const errors = console.error;
  console.error = () => {};
  try {
    assert.throws(() =>
      cleanups.add({
        name: "the API",
        sync: () => {
          throw new Error("kill failed");
        },
      }),
    );
  } finally {
    console.error = errors;
  }
  assert.deepEqual(failures, ["Could not stop the API: kill failed"]);
  assert.deepEqual(await cleanups.run(), failures);
});

test("after sync() too, a new entry is stopped at once", () => {
  const stopped = [];
  const cleanups = createCleanups();
  assert.deepEqual(cleanups.sync(), []);
  assert.throws(() => cleanups.add({ name: "late", sync: () => stopped.push("late") }), /stopping/);
  assert.deepEqual(stopped, ["late"]);
});

test("a signal goes to the command's whole process group; a group already gone is not an error", () => {
  const sent = [];
  assert.equal(
    signalGroup(4321, "SIGTERM", (pid, signal) => sent.push([pid, signal])),
    true,
  );
  assert.deepEqual(sent, [[-4321, "SIGTERM"]]);
  const gone = Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
  assert.equal(
    signalGroup(4321, "SIGTERM", () => {
      throw gone;
    }),
    false,
  );
  const denied = Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  assert.throws(
    () =>
      signalGroup(4321, "SIGTERM", () => {
        throw denied;
      }),
    /EPERM/,
  );
});

/**
 * Whether a process still runs. A killed process whose parent has gone can
 * stay a "zombie" (finished, waiting to be collected) where nothing collects
 * it, as in some containers; on Linux /proc says so ("Z"), and that counts as stopped.
 */
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] !== "Z";
  } catch {
    return true;
  }
};

test(
  "stopping a command stops what it started too, and waits for it",
  { skip: process.platform === "win32" ? "process groups are POSIX only" : false },
  async () => {
    // A shell that starts a long sleep in the background and waits, as pnpm waits for its tools.
    const child = spawn("sh", ["-c", "sleep 30 & echo $!; wait"], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const exited = new Promise((done) => child.once("exit", done));
    const grandchild = await new Promise((resolve) =>
      child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))),
    );
    assert.ok(isAlive(grandchild), "the background sleep should be running");
    await stopCommandTree(child, exited, 5_000);
    assert.ok(child.exitCode !== null || child.signalCode !== null, "the command has exited");
    // The sleep was in the same group, so it got the signal too (allow a moment to be reaped).
    for (let tries = 0; tries < 20 && isAlive(grandchild); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(!isAlive(grandchild), "the background sleep was left running");
  },
);

test("a group stopCommandTree signalled gets one more SIGKILL; a group already gone is fine", async () => {
  const sent = [];
  const kill = (pid, signal) => {
    sent.push([pid, signal]);
    if (signal === "SIGKILL") throw Object.assign(new Error("no such process"), { code: "ESRCH" });
  };
  // Still running: SIGTERM, then (once it has exited) SIGKILL to the group.
  const running = { pid: 4321, exitCode: null, signalCode: null };
  await stopCommandTree(running, Promise.resolve(), 5_000, kill);
  assert.deepEqual(sent, [
    [-4321, "SIGTERM"],
    [-4321, "SIGKILL"],
  ]);
  // Already exited on its own: nothing at teardown (killGroupOnExit sent its SIGKILL then).
  sent.length = 0;
  await stopCommandTree(
    { pid: 4321, exitCode: 0, signalCode: null },
    Promise.resolve(),
    5_000,
    kill,
  );
  assert.deepEqual(sent, []);
});

test("a command's group gets SIGKILL as soon as the command exits; a group already gone is fine", () => {
  const sent = [];
  const child = new EventEmitter();
  child.pid = 4321;
  killGroupOnExit(child, (pid, signal) => {
    sent.push([pid, signal]);
    throw Object.assign(new Error("no such process"), { code: "ESRCH" });
  });
  assert.deepEqual(sent, [], "nothing is sent while the command runs");
  child.emit("exit", 0, null);
  assert.deepEqual(sent, [[-4321, "SIGKILL"]]);
});

test(
  "a program a finished command left running is killed when the command exits",
  { skip: process.platform === "win32" ? "process groups are POSIX only" : false },
  async () => {
    // The shell starts a background program that ignores SIGTERM, prints its id and exits at once.
    const { stdout } = await runCommand(
      "sh",
      ["-c", "(trap '' TERM; exec sleep 30) >/dev/null 2>&1 & echo $!"],
      { cwd: process.cwd(), env: process.env, capture: true, cleanups: { add: () => {} } },
    );
    const leftover = Number(stdout.trim());
    for (let tries = 0; tries < 20 && isAlive(leftover); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(!isAlive(leftover), "the background program outlived the command");
  },
);

test(
  "a program in the group that ignores SIGTERM does not outlive the command",
  { skip: process.platform === "win32" ? "process groups are POSIX only" : false },
  async () => {
    // The background shell ignores SIGTERM; the command itself exits on it.
    const child = spawn("sh", ["-c", "(trap '' TERM; sleep 30) & echo $!; wait"], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const exited = new Promise((done) => child.once("exit", done));
    const stubborn = await new Promise((resolve) =>
      child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(isAlive(stubborn), "the background shell should be running");
    await stopCommandTree(child, exited, 5_000);
    for (let tries = 0; tries < 20 && isAlive(stubborn); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(!isAlive(stubborn), "the program that ignores SIGTERM was left running");
  },
);

test("once the teardown has started, a command's failure on its way out is not printed", () => {
  const error = new Error("pnpm build failed (SIGTERM)");
  assert.equal(failureLine(error, true), null);
  assert.equal(
    failureLine(error, false),
    "\nClean-install check failed: pnpm build failed (SIGTERM)",
  );
});

test("PostgreSQL commands run as postgres only when the script runs as root", () => {
  assert.deepEqual(asDatabaseUser("pg_ctl", ["stop"], 1000), ["pg_ctl", ["stop"]]);
  assert.deepEqual(asDatabaseUser("pg_ctl", ["stop"], 0), [
    "runuser",
    ["-u", "postgres", "--", "pg_ctl", "stop"],
  ]);
});

test("the stuck-database hint gives a stop command that works as root too", () => {
  const where = {
    reason: "pg_ctl: server does not shut down",
    folder: "/tmp/eunomia-db-x",
    dataDir: "/tmp/eunomia-db-x/data",
    pgCtl: "/usr/lib/postgresql/16/bin/pg_ctl",
  };
  const asRoot = stuckDatabaseHint({ ...where, uid: 0 });
  assert.match(asRoot, /^pg_ctl: server does not shut down\n/);
  assert.ok(
    asRoot.includes(
      '"runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl stop -D /tmp/eunomia-db-x/data -m fast"',
    ),
    asRoot,
  );
  assert.ok(asRoot.includes("/tmp/eunomia-db-x/data/postmaster.pid"));
  const asUser = stuckDatabaseHint({ ...where, uid: 1000 });
  assert.ok(
    asUser.includes('"/usr/lib/postgresql/16/bin/pg_ctl stop -D /tmp/eunomia-db-x/data -m fast"'),
  );
  assert.ok(!asUser.includes("runuser"));
});
