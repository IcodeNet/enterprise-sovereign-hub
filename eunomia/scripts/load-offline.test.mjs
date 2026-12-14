/**
 * The pure parts of scripts/load-offline.mjs: the command line, the model-key
 * guard, the shared-database guard and the result summary. The load itself is
 * not run here (too slow and too noisy for CI); run the script by hand.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CONNECTIONS,
  DEFAULT_DURATION_SECONDS,
  DEFAULT_OUT_DIR,
  DEFAULT_WARMUP_SECONDS,
  MODEL_KEY_NAMES,
  assertNotSharedDatabase,
  assertOfflineEnv,
  describeDatabaseUrl,
  parseArgs,
  percentile,
  renderMarkdown,
  summariseLevel,
} from "./load-offline.mjs";

test("with no options, the defaults are doc 19's levels and durations, and a throwaway database", () => {
  assert.deepEqual(parseArgs([]), {
    connections: DEFAULT_CONNECTIONS,
    durationSeconds: DEFAULT_DURATION_SECONDS,
    warmupSeconds: DEFAULT_WARMUP_SECONDS,
    databaseUrl: null,
    outDir: DEFAULT_OUT_DIR,
    pgBinDir: null,
    help: false,
  });
  assert.deepEqual(DEFAULT_CONNECTIONS, [1, 10, 50]);
});

test("options are read, and repeated levels are run once", () => {
  const options = parseArgs([
    "--connections",
    "5, 1,5",
    "--duration",
    "7",
    "--warmup",
    "0",
    "--database-url",
    "postgres://load@127.0.0.1:55471/postgres",
    "--out",
    "elsewhere",
    "--pg-bin",
    "/opt/pg/bin",
  ]);
  assert.deepEqual(options.connections, [5, 1]);
  assert.equal(options.durationSeconds, 7);
  assert.equal(options.warmupSeconds, 0);
  assert.equal(options.databaseUrl, "postgres://load@127.0.0.1:55471/postgres");
  assert.equal(options.outDir, "elsewhere");
  assert.equal(options.pgBinDir, "/opt/pg/bin");
  assert.equal(parseArgs(["--help"]).help, true);
});

test("bad options are refused with a plain message", () => {
  assert.throws(
    () => parseArgs(["--connections", "0"]),
    /--connections must be a whole number of at least 1/,
  );
  assert.throws(() => parseArgs(["--connections", "1,x"]), /not "x"/);
  assert.throws(() => parseArgs(["--duration", "1.5"]), /--duration must be a whole number/);
  assert.throws(
    () => parseArgs(["--warmup", "-1"]),
    /--warmup must be a whole number of at least 0/,
  );
  assert.throws(() => parseArgs(["--duration"]), /--duration needs a value/);
  assert.throws(() => parseArgs(["--duration", "--help"]), /--duration needs a value/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option --fast/);
});

test("the shared development database on port 5433 is refused, others are accepted", () => {
  assert.throws(
    () => parseArgs(["--database-url", "postgres://eunomia:pw@127.0.0.1:5433/eunomia"]),
    /shared development database/,
  );
  assert.throws(() => assertNotSharedDatabase("postgresql://x@localhost:5433/db"), /5433/);
  assert.throws(() => assertNotSharedDatabase("mysql://x@localhost:3306/db"), /postgres:\/\//);
  assert.throws(() => assertNotSharedDatabase("not a url"), /not a valid URL/);
  assert.doesNotThrow(() => assertNotSharedDatabase("postgres://x@localhost/db"));
  assert.doesNotThrow(() => assertNotSharedDatabase("postgres://x@localhost:55471/db"));
});

test("the database is described without its user or password", () => {
  assert.equal(
    describeDatabaseUrl("postgres://user:secret@127.0.0.1:55471/load"),
    "127.0.0.1:55471/load",
  );
  assert.equal(describeDatabaseUrl("postgres://user@db.local/load"), "db.local:5432/load");
});

test("the model-key guard refuses any set key, by name, and allows empty ones", () => {
  assert.doesNotThrow(() => assertOfflineEnv({}));
  assert.doesNotThrow(() =>
    assertOfflineEnv(Object.fromEntries(MODEL_KEY_NAMES.map((name) => [name, ""]))),
  );
  for (const name of MODEL_KEY_NAMES) {
    assert.throws(() => assertOfflineEnv({ [name]: "sk-anything" }), new RegExp(`${name} is set`));
  }
  // Whitespace is a value to the API, so it is refused too.
  assert.throws(() => assertOfflineEnv({ OPENAI_API_KEY: " " }), /OPENAI_API_KEY is set/);
  assert.throws(
    () => assertOfflineEnv({ OPENAI_API_KEY: "a", AZURE_OPENAI_API_KEY: "b" }),
    /OPENAI_API_KEY, AZURE_OPENAI_API_KEY are set/,
  );
});

test("percentiles use the nearest rank", () => {
  const sorted = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.equal(percentile(sorted, 50), 50);
  assert.equal(percentile(sorted, 95), 95);
  assert.equal(percentile(sorted, 99), 99);
  assert.equal(percentile([7], 99), 7);
  assert.equal(percentile([1, 2, 3], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([], 50), null);
});

test("a level's summary counts 2xx as served and everything else as errors", () => {
  const summary = summariseLevel({
    connections: 10,
    latenciesMs: [4, 1, 3, 2, 100, 5, 6, 7],
    statusCounts: { 200: 6, 429: 1, 500: 1 },
    connectionErrors: 2,
    timeouts: 1,
    elapsedSeconds: 2,
  });
  assert.equal(summary.requests, 10);
  assert.equal(summary.turnsServed, 6);
  assert.equal(summary.non2xx, 2);
  assert.equal(summary.errorRate, 0.4);
  assert.equal(summary.turnsPerSecond, 3);
  assert.deepEqual(summary.latencyMs, { p50: 4, p95: 100, p99: 100, max: 100 });
  assert.equal(summary.timeouts, 1);
});

test("a level with no requests has no rates rather than dividing by zero", () => {
  const summary = summariseLevel({
    connections: 1,
    latenciesMs: [],
    statusCounts: {},
    connectionErrors: 0,
    elapsedSeconds: 0,
  });
  assert.equal(summary.errorRate, null);
  assert.equal(summary.turnsPerSecond, null);
  assert.deepEqual(summary.latencyMs, { p50: null, p95: null, p99: null, max: null });
});

test("the markdown table has one row per level and states its conditions", () => {
  const level = summariseLevel({
    connections: 1,
    latenciesMs: [2, 3, 4],
    statusCounts: { 200: 3 },
    connectionErrors: 0,
    elapsedSeconds: 1,
  });
  const markdown = renderMarkdown({
    conditions: {
      commit: "abc123",
      workingTreeClean: true,
      cpuCount: 2,
      cpuModel: "Test CPU",
      totalMemoryGb: 8,
      platform: "Linux",
      nodeVersion: "22.0.0",
      postgres: "throwaway PostgreSQL 16",
      durationSeconds: 20,
      warmupSeconds: 3,
    },
    levels: [{ ...level, apiMemoryMb: 150 }],
  });
  assert.match(markdown, /\| 1 \| 3 \| 3 ms \| 4 ms \| 4 ms \| 4 ms \| 3 \| 0% \| 150 MB \|/);
  assert.match(markdown, /commit abc123, 2 CPUs/);
  assert.match(markdown, /Node\.js 22\.0\.0/);
  assert.match(markdown, /20 s per level after 3 s warm-up/);
  assert.doesNotMatch(markdown, /uncommitted/);
});
