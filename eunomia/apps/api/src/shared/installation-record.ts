/**
 * A database belongs to one installation (E03, doc 24 gap G8, section 4 item 4).
 *
 * An installation is one configured copy of the product for one business
 * (`clients/<name>/`, chosen by EUNOMIA_INSTALLATION). Nothing used to tie a
 * database to the installation that writes to it, so two installations given
 * the same EUNOMIA_DATABASE_URL by mistake would read each other's customers,
 * conversations and approvals with no warning.
 *
 * Now the API writes its installation id into a one-row table,
 * `installation_record`, the first time it starts against a database, and on
 * every later start compares it: a different id stops the start with a plain
 * message naming the setting. A database from before this change has no row
 * yet; the first start after the upgrade writes it, exactly as on an empty
 * database, so an existing installation keeps working with no step of its own.
 *
 * The id is EUNOMIA_INSTALLATION_ID when set, otherwise the installation's
 * name (EUNOMIA_INSTALLATION, default `eunomia`). It comes from configuration,
 * not from a file the server generates, because every copy of one
 * installation (several servers behind a load balancer, or a container that
 * is replaced on each deploy with an empty disk) must give the same id.
 * EUNOMIA_INSTALLATION_ID is for two copies of the same installation that
 * must not share a database either, such as a test copy and the live one.
 *
 * Only the API's own start (`startServer` in server.ts) checks. `buildApp`, which the
 * tests use, does not, so test files that share one database with different
 * installations are not refused.
 */
import pg from "pg";
import { installationId } from "./installation-paths.js";
import { runMigration } from "./postgres-migrate.js";
import { sleep } from "./sleep.js";

/** Something that runs SQL: a pool or one connection. */
export type Queryable = Pick<pg.Pool, "query">;

/** The longest EUNOMIA_INSTALLATION_ID accepted; any longer is surely a mistake. */
export const INSTALLATION_ID_MAX_LENGTH = 100;
/** Letters, digits, dot, dash, underscore and colon: safe to show in a log and a message. */
const ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

/**
 * The id this server runs as, and where it came from (named in messages): one of
 * the two settings, or "default" when neither is set and the id is `eunomia`.
 */
export interface InstallationIdentity {
  id: string;
  source: "EUNOMIA_INSTALLATION_ID" | "EUNOMIA_INSTALLATION" | "default";
}

/**
 * The installation id from the settings: EUNOMIA_INSTALLATION_ID when set (it
 * must be 1 to 100 letters, digits, `.`, `-`, `_` or `:`), else the
 * installation's name. Throws, naming the setting, on an unusable value.
 */
export function installationIdentityFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): InstallationIdentity {
  const given = env.EUNOMIA_INSTALLATION_ID?.trim();
  if (!given) {
    const named = env.EUNOMIA_INSTALLATION?.trim();
    return named
      ? { id: installationId(env), source: "EUNOMIA_INSTALLATION" }
      : { id: installationId(env), source: "default" };
  }
  if (given.length > INSTALLATION_ID_MAX_LENGTH || !ID_PATTERN.test(given)) {
    throw new Error(
      `EUNOMIA_INSTALLATION_ID is not usable: it must be 1 to ${INSTALLATION_ID_MAX_LENGTH} letters, digits, dots, dashes, underscores or colons (for example "brookfield-live"). Fix the setting, or remove it to use the installation's name.`,
    );
  }
  return { id: given, source: "EUNOMIA_INSTALLATION_ID" };
}

/** The start was refused because the database is recorded for another installation. */
export class InstallationMismatchError extends Error {
  public constructor(
    public readonly recorded: string,
    public readonly running: InstallationIdentity,
  ) {
    super(
      [
        `This database belongs to another installation, so the server will not start.`,
        `The database (EUNOMIA_DATABASE_URL) is recorded for installation "${recorded}"; this server runs as "${running.id}" (${describeSource(running)}).`,
        `Starting would let the two installations read each other's data.`,
        `Give this installation its own database in EUNOMIA_DATABASE_URL, or, if this server really is installation "${recorded}", set EUNOMIA_INSTALLATION_ID="${recorded}".`,
        `To hand the database to another installation on purpose, see docs/upgrading.md, "The installation a database belongs to".`,
      ].join(" "),
    );
    this.name = "InstallationMismatchError";
  }
}

/** Where the running id came from, in words for the mismatch message. */
function describeSource(running: InstallationIdentity): string {
  if (running.source === "default") {
    return `the default "${running.id}", because neither EUNOMIA_INSTALLATION_ID nor EUNOMIA_INSTALLATION is set`;
  }
  return `from ${running.source}`;
}

/**
 * The start-up check stopped on a problem that waiting will not fix: the
 * database address cannot be read, or the database refused the user name,
 * password or permission. The message never contains the address or password.
 */
export class InstallationCheckStoppedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InstallationCheckStoppedError";
  }
}

/** The address forms the database driver reads (a path starting with `/` is a local socket). */
const DATABASE_URL_SCHEMES = new Set(["postgres:", "postgresql:", "socket:"]);

/** True when the database driver can read the address; it is never connected to here. */
function databaseUrlReadable(databaseUrl: string): boolean {
  try {
    if (!databaseUrl.startsWith("/")) {
      if (!DATABASE_URL_SCHEMES.has(new URL(databaseUrl).protocol)) return false;
    }
    // The driver reads the address when a client is made, without connecting.
    const reader = new pg.Client({ connectionString: databaseUrl });
    return reader instanceof pg.Client;
  } catch {
    return false;
  }
}

/**
 * Throws InstallationCheckStoppedError when EUNOMIA_DATABASE_URL cannot be read
 * as an address: not `postgres://`, `postgresql://`, `socket:` or a socket path
 * starting with `/`, or one the driver's own reader rejects (for example a port
 * that is not a number). The address itself is never repeated, because it
 * usually holds the password.
 */
export function checkDatabaseUrlReadable(databaseUrl: string): void {
  const readable = databaseUrlReadable(databaseUrl);
  if (!readable) {
    throw new InstallationCheckStoppedError(
      "EUNOMIA_DATABASE_URL cannot be read as a database address, so the server will not start. It should look like postgres://user:password@host:5432/database; a password with special characters must have them percent-encoded (for example @ as %40). The address is not shown here because it usually holds the password.",
    );
  }
}

/**
 * PostgreSQL error codes (SQLSTATE, a five-character code on every error the
 * database sends) that waiting will not fix: class 28 is "invalid
 * authorisation", such as a wrong password (28P01) or a user that may not log
 * in (28000); 42501 is "insufficient privilege", such as no right to create the
 * table. Anything else (a refused or timed-out connection, a database that is
 * starting up) is retried.
 */
export function isPermanentDatabaseError(
  error: unknown,
): error is { code: string; message: string } {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^[0-9A-Z]{5}$/.test(code)) return false;
  return code.startsWith("28") || code === "42501";
}

function permanentDatabaseMessage(error: { code: string; message: string }): string {
  const what = error.code.startsWith("28")
    ? "the database refused the user name or password in EUNOMIA_DATABASE_URL (PostgreSQL error class 28, authentication)"
    : "the database user in EUNOMIA_DATABASE_URL lacks a permission the server needs, such as creating a table (PostgreSQL error 42501, insufficient privilege)";
  return `Could not check which installation the database belongs to, and trying again will not help: ${what}. The database said: ${error.message} (code ${error.code}). Fix the setting or the database user, then start again.`;
}

const CREATE_TABLE = `
create table if not exists installation_record (
  -- Always 1: the table holds one row at most.
  id smallint primary key check (id = 1),
  installation_id text not null,
  recorded_at timestamptz not null default now()
);`;

/**
 * Records `running` on a database with no record ("recorded"), accepts a
 * database recorded for the same id ("matches"), and throws
 * InstallationMismatchError for any other. Two servers starting together on
 * an empty database cannot both record: the insert keeps the first and the
 * second then reads it (and is refused if it differs).
 */
export async function claimDatabase(
  db: Queryable,
  running: InstallationIdentity,
): Promise<"recorded" | "matches"> {
  await runMigration(db, CREATE_TABLE);
  const inserted = await db.query(
    "insert into installation_record (id, installation_id) values (1, $1) on conflict (id) do nothing returning installation_id",
    [running.id],
  );
  if (inserted.rowCount === 1) return "recorded";
  const found = await db.query<{ installation_id: string }>(
    "select installation_id from installation_record where id = 1",
  );
  const recorded = found.rows[0]?.installation_id;
  if (recorded === undefined) {
    throw new Error("installation_record has no row after an insert that kept an existing one");
  }
  if (recorded !== running.id) throw new InstallationMismatchError(recorded, running);
  return "matches";
}

/** After a failed try: the first wait before trying again, in milliseconds. */
export const CLAIM_RETRY_FIRST_MS = 500;
/** Each failed try doubles the wait, up to this. */
export const CLAIM_RETRY_MAX_MS = 30_000;

export interface ClaimAtStartOptions {
  databaseUrl: string;
  env?: NodeJS.ProcessEnv;
  log: { info(object: object, message: string): void; warn(object: object, message: string): void };
  /** Test seam: how one try reaches the database. Default: a short-lived connection. */
  attempt?: (running: InstallationIdentity) => Promise<"recorded" | "matches">;
  /** Test seam: how waiting between tries is done. */
  wait?: (ms: number) => Promise<void>;
}

/** One try over a connection of its own, closed afterwards. */
async function claimOverOwnConnection(
  databaseUrl: string,
  running: InstallationIdentity,
): Promise<"recorded" | "matches"> {
  const client = new pg.Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 5_000,
    query_timeout: 6_000,
  });
  client.on("error", () => undefined); // a lost connection fails the query below instead
  try {
    await client.connect();
    return await claimDatabase(client, running);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * The start-up check. Runs before the server listens, so no request is ever
 * served against a database that has not been checked. A database that cannot
 * be reached is not a reason to stop: the check waits and tries again (500 ms,
 * doubling up to 30 s), as the server lock does (shared/postgres-api-presence.ts),
 * and the server starts listening once it passes. A database recorded for
 * another installation stops the start at once with InstallationMismatchError.
 * So does, with InstallationCheckStoppedError, a problem that waiting cannot
 * fix: an address that cannot be read, a refused user name or password
 * (PostgreSQL error class 28) or a missing permission (42501).
 */
export async function claimDatabaseAtStart(options: ClaimAtStartOptions): Promise<void> {
  const running = installationIdentityFromEnv(options.env);
  checkDatabaseUrlReadable(options.databaseUrl);
  const attempt =
    options.attempt ??
    ((who: InstallationIdentity) => claimOverOwnConnection(options.databaseUrl, who));
  const wait = options.wait ?? sleep;
  let waitMs = CLAIM_RETRY_FIRST_MS;
  for (;;) {
    try {
      const outcome = await attempt(running);
      options.log.info(
        { installation: running.id, source: running.source, outcome },
        outcome === "recorded"
          ? "database recorded as belonging to this installation (first start on it, or first since the upgrade)"
          : "database belongs to this installation",
      );
      return;
    } catch (error) {
      if (error instanceof InstallationMismatchError) throw error;
      if (isPermanentDatabaseError(error)) {
        throw new InstallationCheckStoppedError(permanentDatabaseMessage(error));
      }
      options.log.warn(
        { err: error, retryInMs: waitMs },
        "could not check which installation the database belongs to; not serving yet, retrying",
      );
      await wait(waitMs);
      waitMs = Math.min(waitMs * 2, CLAIM_RETRY_MAX_MS);
    }
  }
}
