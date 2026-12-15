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
 * Steps 1 to 3 and 6 (the guards, the throwaway database, the API start and
 * the clean-up) live in scripts/offline-harness.mjs, shared with the database
 * fault script (scripts/fault-db.mjs).
 *
 * The numbers are for the machine the script runs on; they are not a
 * capacity figure for a deployment (doc 19, section 2.1). CI does not run this
 * script, because shared runners make the numbers noisy; only its unit tests
 * (scripts/load-offline.test.mjs) run there.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LOAD_CUSTOMER_ID,
  LOAD_RATE_LIMIT_PER_MINUTE,
  MODEL_KEY_NAMES,
  SHARED_DEV_DATABASE_PORT,
  TURN_MESSAGES,
  WORKSPACE,
  assertNotSharedDatabase,
  assertOfflineEnv,
  createCleanups,
  describeDatabaseUrl,
  gitConditions,
  machineConditions,
  percentile,
  residentMemoryMb,
  roundTo,
  startApi,
  startThrowawayDatabase,
} from "./offline-harness.mjs";

// Shared with scripts/fault-db.mjs; re-exported so this script's tests and callers keep one import.
export {
  LOAD_CUSTOMER_ID,
  LOAD_RATE_LIMIT_PER_MINUTE,
  MODEL_KEY_NAMES,
  POSTGRES_DEFAULT_PORT,
  SHARED_DEV_DATABASE_PORT,
  TURN_MESSAGES,
  apiEnvironment,
  assertNotSharedDatabase,
  assertOfflineEnv,
  describeDatabaseUrl,
  effectiveDatabaseTarget,
  percentile,
} from "./offline-harness.mjs";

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
/**
 * How long autocannon waits for one reply before counting it as an error:
 * above the API's 20-second turn deadline (DEFAULT_TURN_DEADLINE_MS), so a
 * slow turn is measured by its own fixed reply, and the same as the web
 * app's 25-second chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS).
 */
export const REQUEST_TIMEOUT_SECONDS = 25;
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
  --respect-retry-after  Act like a polite caller: after a 503, wait as long as its
                         Retry-After asks (1 s if it says nothing) before sending
                         again on that connection. Default: send again at once, as
                         autocannon does. Uses the script's own client, not autocannon.
  --max-turns-in-flight <n>
                         Start the API with EUNOMIA_MAX_TURNS_IN_FLIGHT=<n> (default:
                         the API's own default)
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
  "--max-turns-in-flight",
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
    respectRetryAfter: false,
    maxTurnsInFlight: null,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (flag === "--respect-retry-after") {
      options.respectRetryAfter = true;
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
      case "--max-turns-in-flight":
        options.maxTurnsInFlight = positiveInteger(flag, value);
        break;
      default:
        throw new Error(`unknown option ${flag}`); // unreachable: VALUE_FLAGS is checked above
    }
  }
  return options;
}

/** p50, p95 and the slowest of one kind of reply, in ms. */
function shortLatency(values) {
  const ordered = [...values].sort((a, b) => a - b);
  return {
    p50: roundTo(percentile(ordered, 50), 1),
    p95: roundTo(percentile(ordered, 95), 1),
    max: roundTo(ordered.at(-1) ?? null, 1),
  };
}

/**
 * Sums one level up.
 *
 * - `latenciesMs`: the time of every reply received (any status), in ms.
 * - `servedLatenciesMs`: the same for 2xx replies only, and
 *   `refusedLatenciesMs` for 503 replies only (E11 doc 19 item 8: under
 *   overload, accepted turns must keep a bounded time and refused ones must
 *   be refused fast, which the mixed figure hides). Both optional.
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
  servedLatenciesMs = [],
  refusedLatenciesMs = [],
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
    servedLatencyMs: shortLatency(servedLatenciesMs),
    refused503: { count: statusCounts[503] ?? 0, latencyMs: shortLatency(refusedLatenciesMs) },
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
    "| Connections | Turns a second | p50 | p95 | p99 | Slowest | Requests | Error rate | API memory after | Served p95 | 503 replies (p95) |",
    "|-------------|----------------|-----|-----|-----|---------|----------|------------|------------------|------------|-------------------|",
  ];
  for (const level of levels) {
    const errorRate = level.errorRate === null ? "n/a" : `${roundTo(level.errorRate * 100, 2)}%`;
    lines.push(
      `| ${level.connections} | ${cell(level.turnsPerSecond)} | ${cell(level.latencyMs.p50, " ms")} | ` +
        `${cell(level.latencyMs.p95, " ms")} | ${cell(level.latencyMs.p99, " ms")} | ` +
        `${cell(level.latencyMs.max, " ms")} | ${level.requests} | ${errorRate} | ` +
        `${level.apiMemoryMb === null || level.apiMemoryMb === undefined ? "n/a" : `${level.apiMemoryMb} MB`} | ` +
        `${cell(level.servedLatencyMs?.p95, " ms")} | ` +
        `${level.refused503?.count ?? 0} (${cell(level.refused503?.latencyMs.p95, " ms")}) |`,
    );
  }
  lines.push(
    "",
    `Conditions: commit ${conditions.commit}${conditions.workingTreeClean ? "" : " (with uncommitted changes)"}, ` +
      `${conditions.cpuCount} CPUs (${conditions.cpuModel}), ${conditions.totalMemoryGb} GB memory, ` +
      `${conditions.platform}, Node.js ${conditions.nodeVersion}, ${conditions.postgres}; ` +
      `${conditions.durationSeconds} s per level after ${conditions.warmupSeconds} s warm-up; ` +
      `model keys empty (offline turns only); load tool on the same machine as the API and database` +
      `${conditions.client ? `; client: ${conditions.client}` : ""}` +
      `${conditions.maxTurnsInFlight !== undefined ? `; turns in flight limit: ${conditions.maxTurnsInFlight}` : ""}.`,
  );
  return `${lines.join("\n")}\n`;
}

/** Longest wait a polite client honours, so a bad header cannot stall a level. */
const MAX_POLITE_WAIT_MS = 10_000;

/**
 * How long a polite client waits before sending again on this connection:
 * a 503 (the overload refusal) asks for its Retry-After in seconds, 1 s when
 * it says nothing readable; any other reply, none.
 */
export function politeWaitMs(statusCode, retryAfter) {
  if (statusCode !== 503) return 0;
  const seconds = /^\d+$/.test(String(retryAfter ?? "").trim()) ? Number(retryAfter) : 1;
  return Math.min(seconds * 1_000, MAX_POLITE_WAIT_MS);
}

/**
 * One level with polite callers (--respect-retry-after): `connections`
 * workers, each with its own kept-alive connection, sending one turn at a
 * time like autocannon, but waiting out a 503's Retry-After before the next.
 * Returns what `summariseLevel` returns.
 */
export async function runPoliteLevel(api, connections, durationSeconds) {
  const { Agent, request } = await import("node:http");
  const agent = new Agent({ keepAlive: true, maxSockets: connections });
  const latenciesMs = [];
  const servedLatenciesMs = [];
  const refusedLatenciesMs = [];
  const statusCounts = {};
  let connectionErrors = 0;
  let timeouts = 0;
  const startedAt = performance.now();
  const endAt = startedAt + durationSeconds * 1_000;
  const url = new URL("/v1/chat", api.baseUrl);
  const sendOne = (message) =>
    new Promise((resolve) => {
      const sentAt = performance.now();
      const body = JSON.stringify({ message });
      const call = request(
        url,
        {
          method: "POST",
          agent,
          headers: {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
            authorization: `Bearer ${api.token}`,
          },
          timeout: REQUEST_TIMEOUT_SECONDS * 1_000,
        },
        (response) => {
          response.resume();
          response.on("end", () =>
            resolve({
              status: response.statusCode,
              retryAfter: response.headers["retry-after"],
              ms: performance.now() - sentAt,
            }),
          );
        },
      );
      call.on("timeout", () => {
        timeouts += 1;
        call.destroy(new Error("timeout"));
      });
      call.on("error", () => resolve(null));
      call.end(body);
    });
  const worker = async (offset) => {
    let index = offset;
    while (performance.now() < endAt) {
      const result = await sendOne(TURN_MESSAGES[index % TURN_MESSAGES.length]);
      index += 1;
      if (result === null) {
        connectionErrors += 1;
        continue;
      }
      latenciesMs.push(result.ms);
      statusCounts[result.status] = (statusCounts[result.status] ?? 0) + 1;
      if (result.status >= 200 && result.status < 300) servedLatenciesMs.push(result.ms);
      if (result.status === 503) refusedLatenciesMs.push(result.ms);
      const waitMs = Math.min(
        politeWaitMs(result.status, result.retryAfter),
        endAt - performance.now(),
      );
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  };
  await Promise.all(Array.from({ length: connections }, (_, offset) => worker(offset)));
  agent.destroy();
  return summariseLevel({
    connections,
    latenciesMs,
    servedLatenciesMs,
    refusedLatenciesMs,
    statusCounts,
    connectionErrors,
    timeouts,
    elapsedSeconds: (performance.now() - startedAt) / 1_000,
  });
}

// ---------------------------------------------------------------------------
// Everything below starts processes; it is exercised by running the script.
// ---------------------------------------------------------------------------

const cleanups = createCleanups();

let currentLoad = null;

async function runLevel(autocannon, api, connections, durationSeconds) {
  const latenciesMs = [];
  const servedLatenciesMs = [];
  const refusedLatenciesMs = [];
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
    if (statusCode >= 200 && statusCode < 300) servedLatenciesMs.push(responseTime);
    if (statusCode === 503) refusedLatenciesMs.push(responseTime);
    statusCounts[statusCode] = (statusCounts[statusCode] ?? 0) + 1;
  });
  const result = await instance;
  currentLoad = null;
  return summariseLevel({
    connections,
    latenciesMs,
    servedLatenciesMs,
    refusedLatenciesMs,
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
        cleanups.sync();
        process.exit(130);
      }
      stopping = true;
      console.error(`\n${signal}: stopping the load, the API and the database...`);
      currentLoad?.stop();
      cleanups.run().finally(() => process.exit(130));
    });
  }
  process.on("exit", () => cleanups.sync());

  const { default: autocannon } = await import("autocannon");
  const startedAt = new Date();
  const database = options.databaseUrl
    ? {
        url: options.databaseUrl,
        description: `given by --database-url (${describeDatabaseUrl(options.databaseUrl)})`,
      }
    : await startThrowawayDatabase(options.pgBinDir, cleanups);
  const api = await startApi(database.url, options.apiNodeOptions, cleanups, {
    maxTurnsInFlight: options.maxTurnsInFlight,
  });
  const loadLevel = (connections, seconds) =>
    options.respectRetryAfter
      ? runPoliteLevel(api, connections, seconds)
      : runLevel(autocannon, api, connections, seconds);

  if (options.warmupSeconds > 0) {
    console.log(`Warm-up: ${options.warmupSeconds} s at 1 connection (not recorded)`);
    await loadLevel(1, options.warmupSeconds);
  }
  const levels = [];
  for (const connections of options.connections) {
    if (stopping) return;
    console.log(`Load: ${connections} connection(s) for ${options.durationSeconds} s`);
    const level = await loadLevel(connections, options.durationSeconds);
    level.apiMemoryMb = residentMemoryMb(api.pid);
    levels.push(level);
  }
  if (stopping) return;

  const report = {
    schema: "eunomia-load-offline/v1",
    conditions: {
      ...gitConditions(),
      ...machineConditions(),
      autocannonVersion: JSON.parse(
        readFileSync(join(WORKSPACE, "node_modules/autocannon/package.json"), "utf-8"),
      ).version,
      postgres: database.description,
      durationSeconds: options.durationSeconds,
      apiNodeOptions: options.apiNodeOptions,
      client: options.respectRetryAfter
        ? "polite: waits out a 503's Retry-After (--respect-retry-after)"
        : "autocannon: sends again at once, whatever the reply",
      maxTurnsInFlight: options.maxTurnsInFlight ?? "the API's default",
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
    .then(() => cleanups.run())
    .catch(async (error) => {
      console.error(error instanceof Error ? error.message : error);
      await cleanups.run();
      process.exitCode = 1;
    });
}
