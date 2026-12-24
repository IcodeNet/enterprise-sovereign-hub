/**
 * What the offline load script (scripts/load-offline.mjs) and the database
 * fault script (scripts/fault-db.mjs) share: the guards that keep a run
 * offline and away from the shared development database, the throwaway
 * PostgreSQL, the API started offline, and stopping everything on the way out.
 *
 * Both scripts are E11 work (docs/industrialisation/19-e11-resilience-inventory.md,
 * section 4, items 2 and 3). Nothing here runs on import; the pure parts are
 * unit-tested through scripts/load-offline.test.mjs and scripts/fault-db.test.mjs.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chownSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseConnectionString } from "pg-connection-string";

export const WORKSPACE = fileURLToPath(new URL("..", import.meta.url));
export const API_DIR = join(WORKSPACE, "apps/api");
/**
 * Loaded first into every API startApi starts (scripts/loopback-only-preload.mjs),
 * so that throwaway API listens on 127.0.0.1 only, never on every address.
 */
export const LOOPBACK_PRELOAD = new URL("./loopback-only-preload.mjs", import.meta.url).href;

/** The port of the shared development database (postgres/docker-compose.yml); never used. */
export const SHARED_DEV_DATABASE_PORT = 5433;
/**
 * Every variable that would let the API call a paid model. The API reads the
 * first two (agent/online-composer.ts, agent/intent-classifier.ts); the
 * Anthropic one is refused too, in case a provider is added later.
 */
export const MODEL_KEY_NAMES = ["OPENAI_API_KEY", "AZURE_OPENAI_API_KEY", "ANTHROPIC_API_KEY"];
/**
 * The per-customer turn limit for the API under test. The default (30 a
 * minute, shared/rate-limit.ts) would answer 429 instead of running the turn;
 * doc 19 section 2.3 raised it to the same value for the same reason.
 */
export const LOAD_RATE_LIMIT_PER_MINUTE = 1_000_000;
/** How long to wait for /ready after starting the API; a cold TypeScript compile takes a few seconds. */
export const API_READY_TIMEOUT_MS = 60_000;
/** How often /ready is polled while waiting for the API to start. */
export const READY_POLL_MS = 250;
/**
 * How long the API gets to stop after SIGTERM before it is killed: its own
 * graceful stop limit (GRACEFUL_STOP_LIMIT_MS, 25 s) plus 5 s.
 */
export const API_STOP_WAIT_MS = 30_000;
/** The customer a run signs in as; the default installation's mock data has an account for it. */
export const LOAD_CUSTOMER_ID = "customer-001";
/**
 * The chat turns sent, in turn: the same mix as doc 19 section 2.2 (three
 * answered from the account data and product tools, and "hello", which the
 * policy refuses with a fixed reply; all answer 200).
 */
export const TURN_MESSAGES = [
  "What is my balance?",
  "show available savings products",
  "run a projection simulation",
  "hello",
];
/** PostgreSQL's own default port, which pg uses when a URL gives none. */
export const POSTGRES_DEFAULT_PORT = 5432;

/**
 * Where pg would really connect for this URL. pg reads a connection URL with
 * pg-connection-string (the same pinned version pg uses), and the `host` and
 * `port` query parameters win over the URL's own host and port, so
 * `postgres://x@127.0.0.1:55555/db?port=5433` connects to port 5433. With no
 * port pg uses PGPORT, then 5432; the API is started without any PG*
 * variable (apiEnvironment), so 5432. With no host pg uses localhost. A host
 * that starts with "/" is a folder holding a Unix socket.
 */
export function effectiveDatabaseTarget(url) {
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error("--database-url is not a valid URL");
  }
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    throw new Error("--database-url must be a postgres:// or postgresql:// URL");
  }
  const parsed = parseConnectionString(url);
  const rawPort = parsed.port ? String(parsed.port) : "";
  const port = rawPort === "" ? POSTGRES_DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`--database-url has an invalid port "${rawPort}"`);
  }
  return { host: parsed.host || "localhost", port, database: parsed.database ?? "" };
}

/**
 * Refuses a database URL that is not a PostgreSQL URL, or whose effective
 * port is the shared development database's. The port is refused on any host
 * or socket folder, not only 127.0.0.1: a host name, another loopback address
 * or a socket folder can all reach the same server, and a socket's file name
 * carries the port (.s.PGSQL.5433), so the port is the one reliable sign.
 */
export function assertNotSharedDatabase(url) {
  const { port } = effectiveDatabaseTarget(url);
  if (port === SHARED_DEV_DATABASE_PORT) {
    throw new Error(
      `--database-url points at port ${SHARED_DEV_DATABASE_PORT}, the shared development database ` +
        "(counting any port= in its query, which pg obeys); a load or fault run writes thousands " +
        "of rows, so use a throwaway one (leave --database-url out)",
    );
  }
}

/** The database's effective host, port and name, without the user or password, for the results. */
export function describeDatabaseUrl(url) {
  const { host, port, database } = effectiveDatabaseTarget(url);
  return `${host}:${port}/${database}`;
}

/**
 * Throws if any model key is set. Whitespace counts as set: the API's own
 * checks treat any non-empty value as a key.
 */
export function assertOfflineEnv(env) {
  const set = MODEL_KEY_NAMES.filter((name) => (env[name] ?? "") !== "");
  if (set.length > 0) {
    throw new Error(
      `Refusing to run: ${set.join(", ")} ${set.length === 1 ? "is" : "are"} set. ` +
        "This script is offline only and must never call a paid model; " +
        `run it with ${set.map((name) => `${name}=`).join(" ")} (empty).`,
    );
  }
}

/**
 * Nearest-rank percentile: the smallest value that at least p in every 100
 * values do not exceed. `sorted` must be sorted from fastest to slowest.
 * Null for no values.
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/** Rounds to a number of decimal places; null stays null. */
export function roundTo(value, places) {
  if (value === null || value === undefined) return null;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * The API's whole environment. A short, explicit list: nothing from the shell
 * (model keys, Langfuse, PG* variables, a .env) reaches the API, and every
 * model key is set empty on top, so the API cannot switch online even if the
 * guard above were skipped. Only PATH and HOME are taken from `sourceEnv`.
 */
export function apiEnvironment({
  databaseUrl,
  port,
  token,
  nodeOptions = null,
  sourceEnv = process.env,
}) {
  const env = {
    PATH: sourceEnv.PATH ?? "",
    HOME: sourceEnv.HOME ?? os.tmpdir(),
    NODE_ENV: "development",
    PORT: String(port),
    EUNOMIA_DATABASE_URL: databaseUrl,
    EUNOMIA_AUTH_TOKENS_JSON: JSON.stringify({
      [token]: { customerId: LOAD_CUSTOMER_ID, role: "customer" },
    }),
    EUNOMIA_RATE_LIMIT_PER_MINUTE: String(LOAD_RATE_LIMIT_PER_MINUTE),
    // Required outside tests; the scripts send no Origin header, so this is only
    // the local web app's address, as `pnpm dev` sets it (scripts/dev-env.mjs).
    EUNOMIA_ALLOWED_ORIGINS: "http://localhost:3000",
    EUNOMIA_OLLAMA_BASE_URL: "",
    LANGFUSE_PUBLIC_KEY: "",
    LANGFUSE_SECRET_KEY: "",
    LANGFUSE_HOST: "",
  };
  for (const name of MODEL_KEY_NAMES) env[name] = "";
  // Only from --api-node-options (for example a CPU profile); never from the shell's NODE_OPTIONS.
  if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
  return env;
}

// ---------------------------------------------------------------------------
// Everything below starts or stops processes; it is exercised by running the scripts.
// ---------------------------------------------------------------------------

/** Prints a stop that failed and adds it to `failures`. */
function cleanupFailed(entry, error, failures) {
  const sentence = `Could not stop ${entry.name}: ${error instanceof Error ? error.message : error}`;
  console.error(sentence);
  failures.push(sentence);
}

/**
 * A list of things to stop on the way out, newest first. Each entry has a
 * sync stop (for the process "exit" handler, which cannot wait) and may have
 * an async one (for a polite stop on success, failure or the first Ctrl+C).
 * A stop that fails is reported and the others still run; `sync()` and
 * `run()` give back the failures (a list of plain sentences, empty when
 * everything stopped), so a script can say so and exit non-zero instead of
 * reporting a clean run.
 */
export function createCleanups() {
  const entries = [];
  let cleanedUp = false;
  let cleanupPromise = null;
  // True once sync() or run() has begun: from then on nothing new may start.
  let stopping = false;
  // The polite stop's list of failures, kept so a late entry's failure joins it.
  const runFailures = [];
  return {
    /**
     * Registers something to stop. If the stop has already begun (a Ctrl+C or
     * SIGTERM arrived while the script was still starting things), the new
     * entry is stopped at once, since the pass over the list may be over, and
     * add() throws, so the caller does not go on to start what it registered
     * (a database server, say) after everything else was stopped.
     */
    add(entry) {
      if (!stopping) {
        entries.push(entry);
        return;
      }
      try {
        entry.sync();
      } catch (error) {
        cleanupFailed(entry, error, runFailures);
      }
      throw new Error(`stopping: ${entry.name} was stopped as soon as it was registered`);
    },
    /** Whether the stop has begun; a script checks this before starting its next step. */
    get stopping() {
      return stopping;
    },
    /** Stops everything at once; safe to call more than once (later calls return []). */
    sync() {
      stopping = true;
      if (cleanedUp) return [];
      cleanedUp = true;
      const failures = [];
      for (const entry of [...entries].reverse()) {
        try {
          entry.sync();
        } catch (error) {
          cleanupFailed(entry, error, failures);
        }
      }
      return failures;
    },
    /** Stops everything once, politely; a second call waits for the first and gets the same list. */
    run() {
      stopping = true;
      cleanupPromise ??= (async () => {
        for (const entry of [...entries].reverse()) {
          try {
            await (entry.async ?? entry.sync)();
          } catch (error) {
            cleanupFailed(entry, error, runFailures);
          }
        }
        cleanedUp = true;
        return runFailures;
      })();
      return cleanupPromise;
    },
  };
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf-8", ...options });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || result.error?.message || "").trim()}`,
    );
  }
  return result.stdout.trim();
}

/** Like run(), without blocking: other timers (traffic, /ready polls) keep running meanwhile. */
export function runAsync(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(`${command} ${args.join(" ")} failed: ${output.trim()}`));
    });
  });
}

export function gitConditions() {
  const commit = run("git", ["rev-parse", "HEAD"], { cwd: WORKSPACE });
  const status = run("git", ["status", "--porcelain", "--", "."], { cwd: WORKSPACE });
  return { commit, workingTreeClean: status === "" };
}

/** The machine a run's numbers hold for. */
export function machineConditions() {
  const cpus = os.cpus();
  return {
    cpuCount: os.availableParallelism(),
    cpuModel: cpus[0]?.model?.trim() ?? "unknown",
    totalMemoryGb: Math.round(os.totalmem() / 1024 ** 3),
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    nodeVersion: process.versions.node,
  };
}

/**
 * PostgreSQL refuses to run as root, so as root its commands run as the
 * `postgres` system user (which the PostgreSQL packages create).
 */
export function asDatabaseUser(command, args, uid = process.getuid?.()) {
  if (uid !== 0) return [command, args];
  return ["runuser", ["-u", "postgres", "--", command, ...args]];
}

/**
 * The message when the throwaway database could not be stopped: where it is,
 * and the command that stops it. As root that command runs as `postgres`
 * too (`runuser -u postgres --`), or it fails as PostgreSQL's own did.
 */
export function stuckDatabaseHint({ reason, folder, dataDir, pgCtl, uid = process.getuid?.() }) {
  const [command, args] = asDatabaseUser(pgCtl, ["stop", "-D", dataDir, "-m", "fast"], uid);
  return (
    `${reason}\nThe database folder ${folder} is kept, with the server's process id ` +
    `in ${join(dataDir, "postmaster.pid")}; stop it with ` +
    `"${[command, ...args].join(" ")}", then remove the folder.`
  );
}

/**
 * Starts a PostgreSQL of its own, with its data in a new folder under the
 * system's temporary folder, on a free port that is never the shared one.
 * Returns its URL and description, plus what the fault script needs to stop
 * and start that same server again: its data folder, and `stopAsync()` and
 * `startAsync()`, which do not block the script's own timers.
 */
export async function startThrowawayDatabase(
  pgBinDir,
  cleanups,
  { folderPrefix = "eunomia-load-" } = {},
) {
  const binDir = pgBinDir ?? run("pg_config", ["--bindir"]);
  const initdb = join(binDir, "initdb");
  const pgCtl = join(binDir, "pg_ctl");
  if (!existsSync(initdb) || !existsSync(pgCtl)) {
    throw new Error(`initdb and pg_ctl not found in ${binDir}; pass --pg-bin or --database-url`);
  }
  const folder = mkdtempSync(join(os.tmpdir(), folderPrefix));
  const dataDir = join(folder, "data");
  const port = await freePort();
  const user = "eunomia_load";
  const url = `postgres://${user}@127.0.0.1:${port}/postgres`;
  // A free port could in theory be the shared database's if that is not running; refuse it anyway.
  assertNotSharedDatabase(url);
  if (process.getuid?.() === 0) {
    const uid = Number(run("id", ["-u", "postgres"]));
    const gid = Number(run("id", ["-g", "postgres"]));
    chownSync(folder, uid, gid);
  }
  // Stops only the server whose data is in this folder; fast = end sessions now; -w = wait until gone.
  const stopArgs = () => asDatabaseUser(pgCtl, ["stop", "-D", dataDir, "-m", "fast", "-w"]);
  const stop = () => {
    if (!existsSync(join(dataDir, "postmaster.pid"))) return;
    run(...stopArgs());
  };
  cleanups.add({
    name: `the throwaway database in ${folder}`,
    sync: () => {
      try {
        stop();
      } catch (error) {
        // Keep the folder: it holds the data and postmaster.pid (the server's
        // process id), which is what anyone needs to find and stop the server.
        throw new Error(stuckDatabaseHint({ reason: error.message, folder, dataDir, pgCtl }), {
          cause: error,
        });
      }
      rmSync(folder, { recursive: true, force: true });
    },
  });

  // trust: no password, acceptable because it listens on 127.0.0.1 only and lives for this run.
  const [initCommand, initArgs] = asDatabaseUser(initdb, [
    "-D",
    dataDir,
    "-U",
    user,
    "--auth=trust",
    "--no-sync",
  ]);
  run(initCommand, initArgs);
  const serverOptions = `-p ${port} -k ${folder} -c listen_addresses=127.0.0.1`;
  // Starts the server; -w returns only once it accepts connections.
  const startArgs = () =>
    asDatabaseUser(pgCtl, [
      "start",
      "-D",
      dataDir,
      "-o",
      serverOptions,
      "-l",
      join(folder, "postgres.log"),
      "-w",
    ]);
  run(...startArgs());
  const version = run(join(binDir, "postgres"), ["--version"]);
  console.log(`Database: throwaway ${version} on port ${port}, data in ${dataDir}`);
  return {
    url,
    port,
    dataDir,
    stopAsync: () => runAsync(...stopArgs()),
    startAsync: () => runAsync(...startArgs()),
    description: `throwaway ${version} on 127.0.0.1:${port}, data under ${os.tmpdir()}, removed after the run`,
  };
}

async function waitForReady(baseUrl, child) {
  const deadline = Date.now() + API_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`the API exited with code ${child.exitCode} while starting`);
    try {
      const response = await fetch(`${baseUrl}/ready`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  throw new Error(`the API was not ready after ${API_READY_TIMEOUT_MS / 1000} s`);
}

/**
 * Starts the API from source the way its image does, offline, signed in with a
 * fresh private token, listening on 127.0.0.1 only (LOOPBACK_PRELOAD; the API
 * on its own listens on every address). `apiDir` is the API folder to start
 * (default this workspace's); the upgrade check (scripts/upgrade-check.mjs)
 * passes an older release's, which starts the same way.
 */
export async function startApi(databaseUrl, nodeOptions, cleanups, { apiDir = API_DIR } = {}) {
  const port = await freePort();
  const token = `load-${randomBytes(18).toString("hex")}`;
  const child = spawn(
    process.execPath,
    [
      // From this file's folder, not the API's: an older release's API has no such file.
      "--import",
      LOOPBACK_PRELOAD,
      "--import",
      "../../scripts/legacy-env-guard-preload.mjs",
      "--import",
      "tsx",
      "src/server.ts",
    ],
    {
      cwd: apiDir,
      env: apiEnvironment({ databaseUrl, port, token, nodeOptions }),
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4_000);
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  /** Asks the API to stop (SIGTERM), and kills it if it has not gone within API_STOP_WAIT_MS. */
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), API_STOP_WAIT_MS);
    await exited;
    clearTimeout(timer);
  };
  cleanups.add({
    name: "the API",
    sync: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    },
    async: stop,
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForReady(baseUrl, child);
  } catch (error) {
    throw new Error(`${error.message}\n${stderr}`, { cause: error });
  }
  console.log(`API: ready on ${baseUrl} (pid ${child.pid})`);
  // stderrTail: the last few thousand characters the API wrote to its error output, for a report.
  return { baseUrl, token, pid: child.pid, child, stop, stderrTail: () => stderr };
}

/** The API process's resident memory in MB, from /proc (Linux only); null elsewhere. */
export function residentMemoryMb(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf-8");
    const kb = Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1]);
    return Number.isFinite(kb) ? Math.round(kb / 1024) : null;
  } catch {
    return null;
  }
}
