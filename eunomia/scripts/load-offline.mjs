/**
 * A repeatable offline load test of the Eunomia API (E11, item 2 of section 4
 * in docs/industrialisation/19-e11-resilience-inventory.md).
 *
 *   node scripts/load-offline.mjs                       # 1, 10 and 50 connections, 20 s each
 *   node scripts/load-offline.mjs --connections 1,10 --duration 5
 *   node scripts/load-offline.mjs --database-url postgres://user@127.0.0.1:55432/db
 *   node scripts/load-offline.mjs --connections 50 --api-node-options "--cpu-prof --cpu-prof-dir=/tmp/prof"
 *   node scripts/load-offline.mjs --help
 *
 * What it does, in order:
 *
 * 1. Refuses to run if a model key (OPENAI_API_KEY, AZURE_OPENAI_API_KEY,
 *    ANTHROPIC_API_KEY) is set in the shell, so a load run can never spend money.
 *    The API it starts is given those keys empty as well.
 * 2. Starts a throwaway PostgreSQL with its data in a new folder under the
 *    system's temporary folder, on a free port, unless --database-url names
 *    one. The shared development database (port 5433) is refused either way:
 *    a load run writes thousands of trace and audit rows.
 * 3. Starts the API from source the way its image does, offline (no model
 *    keys, no Langfuse, no Ollama), signed in with a fresh private token made
 *    for this run, and waits for /ready.
 * 4. Runs autocannon (a load-testing library, pinned in the lockfile) once
 *    per concurrency level (how many requests are in flight at once), sending
 *    real chat turns, and records every reply's latency itself so the p95 is
 *    exact (autocannon's own report has p90 and p97.5, not p95).
 * 5. Writes the results, with the conditions they hold for (commit, CPU
 *    count, Node version, durations), as JSON and as a short markdown table,
 *    into load-results/ (not committed) and prints the table.
 * 6. Stops everything it started, on success, on failure and on Ctrl+C:
 *    the load, the API, the throwaway database, and its temporary folder.
 *
 * The numbers are for the machine the script runs on; they are not a
 * capacity figure for a deployment (doc 19, section 2.1). CI does not run this
 * script, because shared runners make the numbers noisy; only its unit tests
 * (scripts/load-offline.test.mjs) run there.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseConnectionString } from "pg-connection-string";

const WORKSPACE = fileURLToPath(new URL("..", import.meta.url));
const API_DIR = join(WORKSPACE, "apps/api");

/** The concurrency levels doc 19 section 2.3 measured: one at a time, light and heavy load. */
export const DEFAULT_CONNECTIONS = [1, 10, 50];
/** Seconds per level; the same as doc 19 section 2.3, long enough for a few thousand turns. */
export const DEFAULT_DURATION_SECONDS = 20;
/**
 * Seconds of load at one connection before the measured levels, not recorded:
 * the first turns load and compile code and fill the in-memory caches, which
 * would otherwise show up as a slow tail on the first level only.
 */
export const DEFAULT_WARMUP_SECONDS = 3;
/** Where results go, relative to eunomia/; listed in .gitignore. */
export const DEFAULT_OUT_DIR = "load-results";
/** The port of the shared development database (postgres/docker-compose.yml); never loaded. */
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
/**
 * How long autocannon waits for one reply before counting it as an error:
 * above the API's 20-second turn deadline (DEFAULT_TURN_DEADLINE_MS), so a
 * slow turn is measured by its own fixed reply, and the same as the web
 * app's 25-second chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS).
 */
export const REQUEST_TIMEOUT_SECONDS = 25;
/** How long to wait for /ready after starting the API; a cold TypeScript compile takes a few seconds. */
export const API_READY_TIMEOUT_MS = 60_000;
/** How often /ready is polled while waiting. */
export const READY_POLL_MS = 250;
/**
 * How long the API gets to stop after SIGTERM before it is killed: its own
 * graceful stop limit (GRACEFUL_STOP_LIMIT_MS, 25 s) plus 5 s.
 */
export const API_STOP_WAIT_MS = 30_000;
/** The customer the run signs in as; the default installation's mock data has an account for it. */
export const LOAD_CUSTOMER_ID = "customer-001";
/**
 * The chat turns sent, in turn, by every connection: the same mix as doc 19
 * section 2.2 (three answered from the account data and product tools, and
 * "hello", which the policy refuses with a fixed reply; all answer 200).
 */
export const TURN_MESSAGES = [
  "What is my balance?",
  "show available savings products",
  "run a projection simulation",
  "hello",
];
/** The percentiles reported, as in doc 19 section 2 (p50 is the median). */
export const PERCENTILES = [50, 95, 99];

export const USAGE = `Usage: node scripts/load-offline.mjs [options]

  --connections <list>   Concurrency levels, comma-separated (default ${DEFAULT_CONNECTIONS.join(",")})
  --duration <seconds>   Seconds of load per level (default ${DEFAULT_DURATION_SECONDS})
  --warmup <seconds>     Unrecorded load before the levels, 0 for none (default ${DEFAULT_WARMUP_SECONDS})
  --database-url <url>   Use this PostgreSQL instead of starting a throwaway one
                         (never the shared development database on port ${SHARED_DEV_DATABASE_PORT})
  --out <dir>            Folder for the JSON and markdown results (default ${DEFAULT_OUT_DIR}/)
  --pg-bin <dir>         Folder holding initdb and pg_ctl (default: pg_config --bindir)
  --api-node-options <flags>
                         Node.js flags for the API process only, given to it as NODE_OPTIONS,
                         for example "--cpu-prof --cpu-prof-dir=/tmp/prof" to profile it
                         (default: none). The value may start with --.
  --help                 Show this text

Model keys (${MODEL_KEY_NAMES.join(", ")}) must be empty; the script refuses to run otherwise.`;

/** The options that take a value; --help is the only one that does not. */
const VALUE_FLAGS = [
  "--connections",
  "--duration",
  "--warmup",
  "--database-url",
  "--out",
  "--pg-bin",
  "--api-node-options",
];

/** Options whose value is itself a list of flags, so it may start with "--". */
const FLAG_LIST_VALUES = ["--api-node-options"];

function positiveInteger(name, raw, { allowZero = false } = {}) {
  const value = Number(raw);
  const lowest = allowZero ? 0 : 1;
  if (!Number.isInteger(value) || value < lowest) {
    throw new Error(`${name} must be a whole number of at least ${lowest}, not "${raw}"`);
  }
  return value;
}

/** Reads the command line; throws with a plain message on anything it does not know. */
export function parseArgs(argv) {
  const options = {
    connections: [...DEFAULT_CONNECTIONS],
    durationSeconds: DEFAULT_DURATION_SECONDS,
    warmupSeconds: DEFAULT_WARMUP_SECONDS,
    databaseUrl: null,
    outDir: DEFAULT_OUT_DIR,
    pgBinDir: null,
    apiNodeOptions: null,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (!VALUE_FLAGS.includes(flag)) {
      throw new Error(`unknown option ${flag}`);
    }
    const value = argv[index + 1];
    if (
      value === undefined ||
      value.trim() === "" ||
      (value.startsWith("--") && !FLAG_LIST_VALUES.includes(flag))
    ) {
      throw new Error(`${flag} needs a value`);
    }
    index += 1;
    switch (flag) {
      case "--connections": {
        const levels = value.split(",").map((part) => positiveInteger(flag, part.trim()));
        options.connections = [...new Set(levels)];
        break;
      }
      case "--duration":
        options.durationSeconds = positiveInteger(flag, value);
        break;
      case "--warmup":
        options.warmupSeconds = positiveInteger(flag, value, { allowZero: true });
        break;
      case "--database-url":
        assertNotSharedDatabase(value);
        options.databaseUrl = value;
        break;
      case "--out":
        options.outDir = value;
        break;
      case "--pg-bin":
        options.pgBinDir = value;
        break;
      case "--api-node-options":
        options.apiNodeOptions = value.trim();
        break;
      default:
        throw new Error(`unknown option ${flag}`); // unreachable: VALUE_FLAGS is checked above
    }
  }
  return options;
}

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
        "(counting any port= in its query, which pg obeys); a load run writes thousands of rows, " +
        "so use a throwaway one (leave --database-url out)",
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
        "This load test is offline only and must never call a paid model; " +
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

function roundTo(value, places) {
  if (value === null) return null;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * Sums one level up.
 *
 * - `latenciesMs`: the time of every reply received (any status), in ms.
 * - `statusCounts`: replies per HTTP status code.
 * - `connectionErrors`: requests that got no reply at all (refused, reset,
 *   timed out), as autocannon counts them in `errors`.
 * - `elapsedSeconds`: how long the level actually ran.
 *
 * A turn counts as served when it answered 2xx; the error rate is everything
 * else (non-2xx replies and requests with no reply) over every request sent.
 */
export function summariseLevel({
  connections,
  latenciesMs,
  statusCounts,
  connectionErrors,
  timeouts = 0,
  elapsedSeconds,
}) {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  let served = 0;
  let non2xx = 0;
  for (const [status, count] of Object.entries(statusCounts)) {
    if (Number(status) >= 200 && Number(status) < 300) served += count;
    else non2xx += count;
  }
  const requests = served + non2xx + connectionErrors;
  const latency = Object.fromEntries(
    PERCENTILES.map((p) => [`p${p}`, roundTo(percentile(sorted, p), 1)]),
  );
  return {
    connections,
    elapsedSeconds: roundTo(elapsedSeconds, 2),
    requests,
    turnsServed: served,
    non2xx,
    connectionErrors,
    timeouts,
    errorRate: requests === 0 ? null : roundTo((non2xx + connectionErrors) / requests, 4),
    turnsPerSecond: elapsedSeconds > 0 ? roundTo(served / elapsedSeconds, 1) : null,
    latencyMs: { ...latency, max: roundTo(sorted.at(-1) ?? null, 1) },
    statusCounts,
  };
}

function cell(value, suffix = "") {
  return value === null || value === undefined ? "n/a" : `${value}${suffix}`;
}

/** The short markdown table for a whole run, with its conditions under it. */
export function renderMarkdown(report) {
  const { conditions, levels } = report;
  const lines = [
    "| Connections | Turns a second | p50 | p95 | p99 | Slowest | Requests | Error rate | API memory after |",
    "|-------------|----------------|-----|-----|-----|---------|----------|------------|------------------|",
  ];
  for (const level of levels) {
    const errorRate = level.errorRate === null ? "n/a" : `${roundTo(level.errorRate * 100, 2)}%`;
    lines.push(
      `| ${level.connections} | ${cell(level.turnsPerSecond)} | ${cell(level.latencyMs.p50, " ms")} | ` +
        `${cell(level.latencyMs.p95, " ms")} | ${cell(level.latencyMs.p99, " ms")} | ` +
        `${cell(level.latencyMs.max, " ms")} | ${level.requests} | ${errorRate} | ` +
        `${level.apiMemoryMb === null || level.apiMemoryMb === undefined ? "n/a" : `${level.apiMemoryMb} MB`} |`,
    );
  }
  lines.push(
    "",
    `Conditions: commit ${conditions.commit}${conditions.workingTreeClean ? "" : " (with uncommitted changes)"}, ` +
      `${conditions.cpuCount} CPUs (${conditions.cpuModel}), ${conditions.totalMemoryGb} GB memory, ` +
      `${conditions.platform}, Node.js ${conditions.nodeVersion}, ${conditions.postgres}; ` +
      `${conditions.durationSeconds} s per level after ${conditions.warmupSeconds} s warm-up; ` +
      `model keys empty (offline turns only); load tool on the same machine as the API and database.`,
  );
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Everything below starts processes; it is exercised by running the script.
// ---------------------------------------------------------------------------

/** Things to stop on the way out, newest first. Each entry has a sync stop for the exit handler. */
const cleanups = [];
let cleanedUp = false;

function cleanUpSync() {
  if (cleanedUp) return;
  cleanedUp = true;
  for (const cleanup of cleanups.reverse()) {
    try {
      cleanup.sync();
    } catch (error) {
      console.error(`Could not stop ${cleanup.name}: ${error.message}`);
    }
  }
}

let cleanupPromise = null;

/** Stops everything once, politely; a second call waits for the first. */
function cleanUp() {
  cleanupPromise ??= (async () => {
    for (const cleanup of [...cleanups].reverse()) {
      try {
        await (cleanup.async ?? cleanup.sync)();
      } catch (error) {
        console.error(`Could not stop ${cleanup.name}: ${error.message}`);
      }
    }
    cleanedUp = true;
  })();
  return cleanupPromise;
}

function freePort() {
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

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf-8", ...options });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || result.error?.message || "").trim()}`,
    );
  }
  return result.stdout.trim();
}

function gitConditions() {
  const commit = run("git", ["rev-parse", "HEAD"], { cwd: WORKSPACE });
  const status = run("git", ["status", "--porcelain", "--", "."], { cwd: WORKSPACE });
  return { commit, workingTreeClean: status === "" };
}

/**
 * PostgreSQL refuses to run as root, so as root its commands run as the
 * `postgres` system user (which the PostgreSQL packages create).
 */
function asDatabaseUser(command, args) {
  if (process.getuid?.() !== 0) return [command, args];
  return ["runuser", ["-u", "postgres", "--", command, ...args]];
}

async function startThrowawayDatabase(pgBinDir) {
  const binDir = pgBinDir ?? run("pg_config", ["--bindir"]);
  const initdb = join(binDir, "initdb");
  const pgCtl = join(binDir, "pg_ctl");
  if (!existsSync(initdb) || !existsSync(pgCtl)) {
    throw new Error(`initdb and pg_ctl not found in ${binDir}; pass --pg-bin or --database-url`);
  }
  const folder = mkdtempSync(join(os.tmpdir(), "eunomia-load-"));
  const dataDir = join(folder, "data");
  const port = await freePort();
  if (process.getuid?.() === 0) {
    const uid = Number(run("id", ["-u", "postgres"]));
    const gid = Number(run("id", ["-g", "postgres"]));
    chownSync(folder, uid, gid);
  }
  const stopDatabase = () => {
    if (existsSync(join(dataDir, "postmaster.pid"))) {
      // Stops only the server whose data is in this folder; fast = end sessions now.
      const [command, args] = asDatabaseUser(pgCtl, ["stop", "-D", dataDir, "-m", "fast", "-w"]);
      spawnSync(command, args, { stdio: "ignore" });
    }
    rmSync(folder, { recursive: true, force: true });
  };
  cleanups.push({ name: `the throwaway database in ${folder}`, sync: stopDatabase });

  const user = "eunomia_load";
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
  const [startCommand, startArgs] = asDatabaseUser(pgCtl, [
    "start",
    "-D",
    dataDir,
    "-o",
    serverOptions,
    "-l",
    join(folder, "postgres.log"),
    "-w",
  ]);
  run(startCommand, startArgs);
  const version = run(join(binDir, "postgres"), ["--version"]);
  console.log(`Database: throwaway ${version} on port ${port}, data in ${dataDir}`);
  return {
    url: `postgres://${user}@127.0.0.1:${port}/postgres`,
    description: `throwaway ${version} on 127.0.0.1:${port}, data under ${os.tmpdir()}, removed after the run`,
  };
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
    // Required outside tests; the load sends no Origin header, so this is only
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

async function startApi(databaseUrl, nodeOptions) {
  const port = await freePort();
  const token = `load-${randomBytes(18).toString("hex")}`;
  const child = spawn(
    process.execPath,
    ["--import", "../../scripts/legacy-env-guard-preload.mjs", "--import", "tsx", "src/server.ts"],
    {
      cwd: API_DIR,
      env: apiEnvironment({ databaseUrl, port, token, nodeOptions }),
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4_000);
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  cleanups.push({
    name: "the API",
    sync: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    },
    async: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), API_STOP_WAIT_MS);
      await exited;
      clearTimeout(timer);
    },
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForReady(baseUrl, child);
  } catch (error) {
    throw new Error(`${error.message}\n${stderr}`, { cause: error });
  }
  console.log(`API: ready on ${baseUrl} (pid ${child.pid})`);
  return { baseUrl, token, pid: child.pid };
}

/** The API process's resident memory in MB, from /proc (Linux only); null elsewhere. */
function residentMemoryMb(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf-8");
    const kb = Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1]);
    return Number.isFinite(kb) ? Math.round(kb / 1024) : null;
  } catch {
    return null;
  }
}

let currentLoad = null;

async function runLevel(autocannon, api, connections, durationSeconds) {
  const latenciesMs = [];
  const statusCounts = {};
  const instance = autocannon({
    url: api.baseUrl,
    connections,
    duration: durationSeconds,
    timeout: REQUEST_TIMEOUT_SECONDS,
    headers: { "content-type": "application/json", authorization: `Bearer ${api.token}` },
    requests: TURN_MESSAGES.map((message) => ({
      method: "POST",
      path: "/v1/chat",
      body: JSON.stringify({ message }),
    })),
  });
  currentLoad = instance;
  instance.on("response", (_client, statusCode, _bytes, responseTime) => {
    latenciesMs.push(responseTime);
    statusCounts[statusCode] = (statusCounts[statusCode] ?? 0) + 1;
  });
  const result = await instance;
  currentLoad = null;
  return summariseLevel({
    connections,
    latenciesMs,
    statusCounts,
    connectionErrors: result.errors,
    timeouts: result.timeouts,
    elapsedSeconds: result.duration,
  });
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    assertOfflineEnv(process.env);
  } catch (error) {
    console.error(error.message);
    console.error(`\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (stopping) {
        cleanUpSync();
        process.exit(130);
      }
      stopping = true;
      console.error(`\n${signal}: stopping the load, the API and the database...`);
      currentLoad?.stop();
      cleanUp().finally(() => process.exit(130));
    });
  }
  process.on("exit", cleanUpSync);

  const { default: autocannon } = await import("autocannon");
  const startedAt = new Date();
  const database = options.databaseUrl
    ? {
        url: options.databaseUrl,
        description: `given by --database-url (${describeDatabaseUrl(options.databaseUrl)})`,
      }
    : await startThrowawayDatabase(options.pgBinDir);
  const api = await startApi(database.url, options.apiNodeOptions);

  if (options.warmupSeconds > 0) {
    console.log(`Warm-up: ${options.warmupSeconds} s at 1 connection (not recorded)`);
    await runLevel(autocannon, api, 1, options.warmupSeconds);
  }
  const levels = [];
  for (const connections of options.connections) {
    if (stopping) return;
    console.log(`Load: ${connections} connection(s) for ${options.durationSeconds} s`);
    const level = await runLevel(autocannon, api, connections, options.durationSeconds);
    level.apiMemoryMb = residentMemoryMb(api.pid);
    levels.push(level);
  }
  if (stopping) return;

  const cpus = os.cpus();
  const report = {
    schema: "eunomia-load-offline/v1",
    conditions: {
      ...gitConditions(),
      cpuCount: os.availableParallelism(),
      cpuModel: cpus[0]?.model?.trim() ?? "unknown",
      totalMemoryGb: Math.round(os.totalmem() / 1024 ** 3),
      platform: `${os.type()} ${os.release()} ${os.arch()}`,
      nodeVersion: process.versions.node,
      autocannonVersion: JSON.parse(
        readFileSync(join(WORKSPACE, "node_modules/autocannon/package.json"), "utf-8"),
      ).version,
      postgres: database.description,
      durationSeconds: options.durationSeconds,
      apiNodeOptions: options.apiNodeOptions,
      warmupSeconds: options.warmupSeconds,
      requestTimeoutSeconds: REQUEST_TIMEOUT_SECONDS,
      rateLimitPerMinute: LOAD_RATE_LIMIT_PER_MINUTE,
      customerId: LOAD_CUSTOMER_ID,
      messages: TURN_MESSAGES,
      modelKeys: "empty (offline turns only)",
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
    },
    levels,
  };
  const markdown = renderMarkdown(report);
  const outDir = join(WORKSPACE, options.outDir);
  mkdirSync(outDir, { recursive: true });
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const jsonPath = join(outDir, `load-offline-${stamp}.json`);
  const markdownPath = join(outDir, `load-offline-${stamp}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdownPath, markdown);
  console.log(`\n${markdown}\nWritten: ${jsonPath}\n         ${markdownPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(() => cleanUp())
    .catch(async (error) => {
      console.error(error instanceof Error ? error.message : error);
      await cleanUp();
      process.exitCode = 1;
    });
}
