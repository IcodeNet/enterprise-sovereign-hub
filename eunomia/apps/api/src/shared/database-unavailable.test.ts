/**
 * E11, doc 19 section 4, item 4: which database errors mean "the database
 * cannot be reached right now" (a turn answers 503 with Retry-After) and
 * which do not (a turn answers the generic 500).
 *
 * Every error tested here is one `pg` really raised: a connection refused by
 * a closed port and a connection or query that took too long need no
 * database; the PostgreSQL errors (administrator shutdown, statement time
 * limit, a lost connection, a constraint violation, a syntax error) come from
 * the PostgreSQL that EUNOMIA_DATABASE_URL names, and are skipped without it.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import test from "node:test";
import pg from "pg";
import { isDatabaseUnavailableError } from "./database-unavailable.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const skipWithoutDatabase = databaseUrl
  ? false
  : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)";
/** Short limits so the time-limit errors come quickly. */
const SHORT_LIMIT_MS = 200;

/** Runs `run` and returns what it threw; fails if it did not throw. */
async function thrownBy(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  assert.fail("expected an error");
}

/** A port nothing listens on: taken from the system, then closed again. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A server that accepts connections and never answers, like a frozen database. */
async function silentServer(): Promise<{ port: number; server: Server }> {
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, server };
}

test("a stopped database (connection refused, ECONNREFUSED) is unavailable", async () => {
  const pool = new pg.Pool({ host: "127.0.0.1", port: await closedPort(), user: "nobody" });
  const error = await thrownBy(() => pool.query("select 1"));
  await pool.end();
  assert.equal((error as { code?: string }).code, "ECONNREFUSED");
  assert.equal(isDatabaseUnavailableError(error), true);
});

test("no connection within the pool's limit (pg-pool's connection timeout) is unavailable", async () => {
  const { port, server } = await silentServer();
  const pool = new pg.Pool({
    host: "127.0.0.1",
    port,
    user: "nobody",
    connectionTimeoutMillis: SHORT_LIMIT_MS,
  });
  const error = await thrownBy(() => pool.query("select 1"));
  await pool.end().catch(() => undefined);
  server.close();
  assert.match((error as Error).message, /timeout/i);
  assert.equal(isDatabaseUnavailableError(error), true);
});

test(
  "the server stopping under a connection (57P01, administrator shutdown) is unavailable",
  { skip: skipWithoutDatabase },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    client.on("error", () => undefined);
    await client.connect();
    // Ends this connection the way a fast stop of the server ends every connection.
    const error = await thrownBy(() =>
      client.query("select pg_terminate_backend(pg_backend_pid())"),
    );
    assert.equal((error as { code?: string }).code, "57P01");
    assert.equal(isDatabaseUnavailableError(error), true);
    // The connection is now gone: what pg raises for the next query on it.
    const next = await thrownBy(() => client.query("select 1"));
    assert.equal(isDatabaseUnavailableError(next), true, String(next));
    await client.end().catch(() => undefined);
  },
);

test(
  "a connection ended while in use ('Connection terminated unexpectedly') is unavailable",
  { skip: skipWithoutDatabase },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    client.on("error", () => undefined);
    await client.connect();
    const running = thrownBy(() => client.query("select pg_sleep(5)"));
    // Cut the network connection under the running query, as a lost network would.
    (
      client as unknown as { connection: { stream: { destroy(): void } } }
    ).connection.stream.destroy();
    const error = await running;
    assert.match((error as Error).message, /^Connection terminated/);
    assert.equal(isDatabaseUnavailableError(error), true);
    await client.end().catch(() => undefined);
  },
);

test(
  "a statement over the time limit (57014) and a query with no answer in time are unavailable",
  { skip: skipWithoutDatabase },
  async () => {
    const statementLimited = new pg.Client({
      connectionString: databaseUrl,
      statement_timeout: SHORT_LIMIT_MS,
    });
    await statementLimited.connect();
    const cancelled = await thrownBy(() => statementLimited.query("select pg_sleep(2)"));
    await statementLimited.end();
    assert.equal((cancelled as { code?: string }).code, "57014");
    assert.equal(isDatabaseUnavailableError(cancelled), true);

    const readLimited = new pg.Client({
      connectionString: databaseUrl,
      query_timeout: SHORT_LIMIT_MS,
    });
    readLimited.on("error", () => undefined);
    await readLimited.connect();
    const unanswered = await thrownBy(() => readLimited.query("select pg_sleep(2)"));
    await readLimited.end().catch(() => undefined);
    assert.equal((unanswered as Error).message, "Query read timeout");
    assert.equal(isDatabaseUnavailableError(unanswered), true);
  },
);

test(
  "a constraint violation (23505) and a syntax error (42601) are not unavailable: they stay 500",
  { skip: skipWithoutDatabase },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query("create temporary table unavailable_check (id int primary key)");
      await client.query("insert into unavailable_check values (1)");
      const duplicate = await thrownBy(() =>
        client.query("insert into unavailable_check values (1)"),
      );
      assert.equal((duplicate as { code?: string }).code, "23505");
      assert.equal(isDatabaseUnavailableError(duplicate), false);
      const syntax = await thrownBy(() => client.query("selec 1"));
      assert.equal((syntax as { code?: string }).code, "42601");
      assert.equal(isDatabaseUnavailableError(syntax), false);
    } finally {
      await client.end();
    }
  },
);

test("bugs and other errors are not unavailable", () => {
  assert.equal(
    isDatabaseUnavailableError(new TypeError("cannot read properties of undefined")),
    false,
  );
  assert.equal(isDatabaseUnavailableError(new Error("unexpected condition")), false);
  // pg's DatabaseError for a constraint violation, without a database to raise it.
  const foreignKey = Object.assign(new pg.DatabaseError("violates foreign key", 0, "error"), {
    code: "23503",
  });
  assert.equal(isDatabaseUnavailableError(foreignKey), false);
  for (const value of [null, undefined, "ECONNREFUSED", 57, { code: 8006 }]) {
    assert.equal(isDatabaseUnavailableError(value), false, String(value));
  }
});

test("an error that is not from the database stays a 500 even when its message mentions a connection", () => {
  // Only pg's own wording counts; a message match on the word "connection" alone would be too wide.
  for (const message of [
    "connection pool for the CRM is not configured",
    "Connection to the platform's bin-day system failed",
    "could not parse connection string",
  ]) {
    assert.equal(isDatabaseUnavailableError(new Error(message)), false, message);
  }
});

test("a protocol violation (08P01) is a fault to fix, not an outage: it stays a 500", () => {
  const protocolViolation = Object.assign(
    new pg.DatabaseError("invalid message format", 0, "error"),
    { code: "08P01" },
  );
  assert.equal(isDatabaseUnavailableError(protocolViolation), false);
});

test("a wrapped cause and every address of a host refusing (AggregateError) are followed", () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED ::1:5432"), {
    code: "ECONNREFUSED",
  });
  assert.equal(isDatabaseUnavailableError(new AggregateError([refused], "")), true);
  assert.equal(isDatabaseUnavailableError(new Error("write failed", { cause: refused })), true);
  // Other SQLSTATE class 08 codes (connection exception), as PostgreSQL reports them.
  const connectionFailure = Object.assign(new pg.DatabaseError("connection failure", 0, "error"), {
    code: "08006",
  });
  assert.equal(isDatabaseUnavailableError(connectionFailure), true);
  // A cause that points at itself cannot make the check loop.
  const loop: Error & { cause?: unknown } = new Error("loop");
  loop.cause = loop;
  assert.equal(isDatabaseUnavailableError(loop), false);
});
