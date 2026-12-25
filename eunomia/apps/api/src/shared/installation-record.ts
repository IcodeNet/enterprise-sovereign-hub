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
 * Only the API's own start (`main` in server.ts) checks. `buildApp`, which the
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

/** The id this server runs as, and which setting gave it (named in messages). */
export interface InstallationIdentity {
  id: string;
  source: "EUNOMIA_INSTALLATION_ID" | "EUNOMIA_INSTALLATION";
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
  if (!given) return { id: installationId(env), source: "EUNOMIA_INSTALLATION" };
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
        `The database (EUNOMIA_DATABASE_URL) is recorded for installation "${recorded}"; this server runs as "${running.id}" (from ${running.source}${running.source === "EUNOMIA_INSTALLATION" ? ', or its default "eunomia" when that is not set' : ""}).`,
        `Starting would let the two installations read each other's data.`,
        `Give this installation its own database in EUNOMIA_DATABASE_URL, or, if this server really is installation "${recorded}", set EUNOMIA_INSTALLATION_ID="${recorded}".`,
        `To hand the database to another installation on purpose, see docs/upgrading.md, "The installation a database belongs to".`,
      ].join(" "),
    );
    this.name = "InstallationMismatchError";
  }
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
 */
export async function claimDatabaseAtStart(options: ClaimAtStartOptions): Promise<void> {
  const running = installationIdentityFromEnv(options.env);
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
      options.log.warn(
        { err: error, retryInMs: waitMs },
        "could not check which installation the database belongs to; not serving yet, retrying",
      );
      await wait(waitMs);
      waitMs = Math.min(waitMs * 2, CLAIM_RETRY_MAX_MS);
    }
  }
}
