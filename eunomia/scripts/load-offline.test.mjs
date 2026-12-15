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
  SHARED_DEV_DATABASE_PORT,
  apiEnvironment,
  assertNotSharedDatabase,
  assertOfflineEnv,
  describeDatabaseUrl,
  parseArgs,
  percentile,
  MAX_POLITE_WAIT_MS,
  REPLY_TIME_NOTE,
  politeWaitMs,
  renderMarkdown,
  runPoliteLevel,
  summariseLevel,
} from "./load-offline.mjs";
import { createServer } from "node:http";

test("with no options, the defaults are doc 19's levels and durations, and a throwaway database", () => {
  assert.deepEqual(parseArgs([]), {
    connections: DEFAULT_CONNECTIONS,
    durationSeconds: DEFAULT_DURATION_SECONDS,
    warmupSeconds: DEFAULT_WARMUP_SECONDS,
    databaseUrl: null,
    outDir: DEFAULT_OUT_DIR,
    pgBinDir: null,
    apiNodeOptions: null,
    respectRetryAfter: false,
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
  assert.equal(options.apiNodeOptions, null);
  assert.equal(options.durationSeconds, 7);
  assert.equal(options.warmupSeconds, 0);
  assert.equal(options.databaseUrl, "postgres://load@127.0.0.1:55471/postgres");
  assert.equal(options.outDir, "elsewhere");
  assert.equal(options.pgBinDir, "/opt/pg/bin");
  assert.equal(parseArgs(["--help"]).help, true);
});

test("--api-node-options takes Node flags, which start with --, and only that option may", () => {
  const options = parseArgs([
    "--api-node-options",
    " --cpu-prof --cpu-prof-dir=/tmp/prof ",
    "--connections",
    "50",
  ]);
  assert.equal(options.apiNodeOptions, "--cpu-prof --cpu-prof-dir=/tmp/prof");
  assert.deepEqual(options.connections, [50]);
  // A value that starts with "--" straight away (no leading space) is the usual case.
  assert.equal(parseArgs(["--api-node-options", "--heap-prof"]).apiNodeOptions, "--heap-prof");
  assert.throws(() => parseArgs(["--api-node-options"]), /--api-node-options needs a value/);
  assert.throws(() => parseArgs(["--api-node-options", "  "]), /--api-node-options needs a value/);
  assert.throws(() => parseArgs(["--out", "--cpu-prof"]), /--out needs a value/);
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

// pg lets `host` and `port` in the query win over the URL's own; each of these
// reached the shared server in review. Parsing only, never a connection.
for (const url of [
  "postgres://x@127.0.0.1/db?port=5433",
  "postgres://x@127.0.0.1:55555/db?port=5433",
  "postgres:///db?host=127.0.0.1&port=5433",
  "postgres://x@db.example/db?port=5433",
  "postgres://x@localhost/db?host=/var/run/postgresql&port=5433",
  "postgres://x@%2Fvar%2Frun%2Fpostgresql:5433/db",
]) {
  test(`the shared-database guard follows pg's own reading of ${url}`, () => {
    assert.throws(() => assertNotSharedDatabase(url), /shared development database/);
    assert.throws(() => parseArgs(["--database-url", url]), /shared development database/);
  });
}

test("a query port away from 5433 is used, and a bad port is refused", () => {
  assert.doesNotThrow(() => assertNotSharedDatabase("postgres://x@127.0.0.1:5433/db?port=55471"));
  assert.equal(
    describeDatabaseUrl("postgres://x@127.0.0.1:5433/db?port=55471"),
    "127.0.0.1:55471/db",
  );
  assert.equal(describeDatabaseUrl("postgres:///db?host=/tmp/pg"), "/tmp/pg:5432/db");
  assert.throws(
    () => assertNotSharedDatabase("postgres://x@127.0.0.1/db?port=abc"),
    /invalid port/,
  );
});

test("the database is described without its user or password", () => {
  assert.equal(
    describeDatabaseUrl("postgres://user:secret@127.0.0.1:55471/load"),
    "127.0.0.1:55471/load",
  );
  assert.equal(describeDatabaseUrl("postgres://user@db.local/load"), "db.local:5432/load");
  assert.doesNotMatch(
    describeDatabaseUrl("postgres://user:secret@127.0.0.1:55471/load"),
    /user|secret/,
  );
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

test("the API gets every model key empty and nothing else from the shell", () => {
  const sourceEnv = {
    PATH: "/usr/bin",
    HOME: "/home/load",
    ...Object.fromEntries(MODEL_KEY_NAMES.map((name) => [name, "sk-from-the-shell"])),
    LANGFUSE_SECRET_KEY: "sk-lf-from-the-shell",
    PGPORT: String(SHARED_DEV_DATABASE_PORT),
    PGHOST: "127.0.0.1",
    EUNOMIA_OLLAMA_BASE_URL: "http://localhost:11434",
  };
  const env = apiEnvironment({
    databaseUrl: "postgres://load@127.0.0.1:55471/postgres",
    port: 4321,
    token: "load-token",
    sourceEnv,
  });
  for (const name of MODEL_KEY_NAMES) assert.equal(env[name], "", `${name} must be empty`);
  assert.equal(env.LANGFUSE_SECRET_KEY, "");
  assert.equal(env.LANGFUSE_PUBLIC_KEY, "");
  assert.equal(env.EUNOMIA_OLLAMA_BASE_URL, "");
  assert.equal(env.PGPORT, undefined);
  assert.equal(env.PGHOST, undefined);
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.EUNOMIA_DATABASE_URL, "postgres://load@127.0.0.1:55471/postgres");
  assert.equal(env.PORT, "4321");
  assert.deepEqual(JSON.parse(env.EUNOMIA_AUTH_TOKENS_JSON), {
    "load-token": { customerId: "customer-001", role: "customer" },
  });
  assert.doesNotMatch(JSON.stringify(env), /from-the-shell/);
  assert.equal(env.NODE_OPTIONS, undefined);
});

test("the API gets NODE_OPTIONS only from --api-node-options, never from the shell", () => {
  const base = {
    databaseUrl: "postgres://load@127.0.0.1:55471/postgres",
    port: 4321,
    token: "load-token",
    sourceEnv: { PATH: "/usr/bin", NODE_OPTIONS: "--inspect" },
  };
  assert.equal(apiEnvironment(base).NODE_OPTIONS, undefined);
  assert.equal(
    apiEnvironment({ ...base, nodeOptions: "--cpu-prof --cpu-prof-dir=/tmp/prof" }).NODE_OPTIONS,
    "--cpu-prof --cpu-prof-dir=/tmp/prof",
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

test("served and 503 replies get their own times, so fast refusals do not hide slow turns", () => {
  const summary = summariseLevel({
    connections: 10,
    latenciesMs: [1, 2, 50, 60],
    servedLatenciesMs: [50, 60],
    refusedLatenciesMs: [1, 2],
    statusCounts: { 200: 2, 503: 2 },
    connectionErrors: 0,
    elapsedSeconds: 1,
  });
  assert.deepEqual(summary.servedLatencyMs, { p50: 50, p95: 60, max: 60 });
  assert.deepEqual(summary.refused503, { count: 2, latencyMs: { p50: 1, p95: 2, max: 2 } });
});

test("only 2xx replies count as served: a redirect or not-modified is an error", () => {
  const summary = summariseLevel({
    connections: 1,
    latenciesMs: [1, 1, 1, 1],
    statusCounts: { 200: 1, 204: 1, 301: 1, 304: 1 },
    connectionErrors: 0,
    elapsedSeconds: 1,
  });
  assert.equal(summary.turnsServed, 2);
  assert.equal(summary.non2xx, 2);
  assert.equal(summary.errorRate, 0.5);
  assert.equal(summary.turnsPerSecond, 2);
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
    servedLatenciesMs: [2, 3, 4],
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
  assert.match(
    markdown,
    /\| 1 \| 3 \| 3 ms \| 4 ms \| 4 ms \| 4 ms \| 3 \| 0% \| 150 MB \| 4 ms \| 0 \(n\/a\) \|/,
  );
  assert.match(markdown, /commit abc123, 2 CPUs/);
  assert.match(markdown, /Node\.js 22\.0\.0/);
  assert.match(markdown, /20 s per level after 3 s warm-up/);
  assert.doesNotMatch(markdown, /uncommitted/);
});

test("--respect-retry-after takes no value", () => {
  assert.equal(parseArgs(["--respect-retry-after"]).respectRetryAfter, true);
  assert.equal(parseArgs(["--respect-retry-after", "--duration", "5"]).durationSeconds, 5);
});

test("a polite client waits out a 503's Retry-After, and nothing else", () => {
  assert.equal(politeWaitMs(503, "1"), 1_000);
  assert.equal(politeWaitMs(503, "3"), 3_000);
  assert.equal(politeWaitMs(503, undefined), 1_000, "a 503 without the header waits a second");
  assert.equal(politeWaitMs(503, "nonsense"), 1_000);
  assert.equal(politeWaitMs(200, "5"), 0);
  assert.equal(MAX_POLITE_WAIT_MS, 10_000);
  assert.equal(politeWaitMs(503, "60"), MAX_POLITE_WAIT_MS, "a long Retry-After is capped");
  assert.equal(politeWaitMs(429, "5"), 0, "only a 503 is waited out");
});

test("a polite level sends again only after the wait a 503 asks for", async () => {
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    calls += 1;
    if (calls === 1) {
      response.writeHead(503, { "retry-after": "1", "content-type": "application/json" });
      response.end("{}");
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    setTimeout(() => response.end("{}"), 100);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const level = await runPoliteLevel({ baseUrl: `http://127.0.0.1:${port}`, token: "t" }, 1, 1.5);
    // One 503, then a 1 s wait, then about 0.5 s of 100 ms turns: a hammering client would send hundreds.
    assert.equal(level.statusCounts[503], 1);
    // The 503's own time is recorded (not the 1 s wait after it: the clock starts at each send).
    assert.equal(level.refused503.count, 1);
    assert.notEqual(level.refused503.latencyMs.p50, null, "the 503's reply time is kept");
    assert.ok(level.refused503.latencyMs.max < 500, JSON.stringify(level.refused503));
    assert.ok(level.servedLatencyMs.max < 500, "waits are not counted as reply time");
    assert.ok(level.statusCounts[200] >= 2 && level.statusCounts[200] <= 6, JSON.stringify(level));
    assert.equal(level.connections, 1);
  } finally {
    server.close();
  }
});

test("a polite level stops waiting when the level ends, even if Retry-After asks for longer", async () => {
  const server = createServer((request, response) => {
    request.resume();
    response.writeHead(503, { "retry-after": "5", "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const startedAt = Date.now();
    const level = await runPoliteLevel({ baseUrl: `http://127.0.0.1:${port}`, token: "t" }, 2, 0.5);
    const tookMs = Date.now() - startedAt;
    assert.ok(tookMs < 2_000, `the level took ${tookMs} ms, not the 5 s Retry-After`);
    // One 503 per connection, then the wait to the end (at most one more as the level closes).
    assert.ok(level.statusCounts[503] >= 2 && level.statusCounts[503] <= 4, JSON.stringify(level));
  } finally {
    server.close();
  }
});

test("the results say that waits are not reply time", () => {
  const level = summariseLevel({
    connections: 1,
    latenciesMs: [2],
    statusCounts: { 200: 1 },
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
  assert.ok(markdown.includes(REPLY_TIME_NOTE));
  assert.match(REPLY_TIME_NOTE, /from sending each request/);
  assert.match(REPLY_TIME_NOTE, /left out/);
});
