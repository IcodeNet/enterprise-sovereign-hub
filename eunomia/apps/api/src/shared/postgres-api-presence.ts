/**
 * "An API server is running", as a lock in PostgreSQL rather than a guess from
 * its connections. Each API server holds one dedicated connection (not one of
 * its pool's, which PostgreSQL's client drops when idle) for its whole life and
 * takes a shared advisory lock on it. An advisory lock is a number any program
 * may lock by agreement; many holders may share it, and it is released the
 * moment the connection ends, however the server stops. `platform-key
 * move-legacy` asks for the same number exclusively: it succeeds only when no
 * server holds it, even a server that has served nothing for hours.
 *
 * Only servers running this version take the lock; an older server is not
 * seen, so stop those by hand first (docs/public-api.md).
 *
 * The numbers in use (they only have to differ from each other):
 *   4_242_006  policy-audit chain appends (policy-audit/postgres-policy-audit-store.ts)
 *   4_242_007  table creation at start-up (shared/postgres-migrate.ts)
 *   4_242_008  an API server is running (this file)
 */
import pg from "pg";

export const API_PRESENCE_LOCK = 4_242_008;

/** How long opening the lock connection may take, so an unanswering host cannot hang start-up. */
export const PRESENCE_CONNECT_TIMEOUT_MS = 3_000;
/** After a lost or failed lock connection: the first wait before trying again, in milliseconds. */
export const PRESENCE_RETRY_FIRST_MS = 500;
/** Each failed try doubles the wait, up to this, so a database that is down is not hammered. */
export const PRESENCE_RETRY_MAX_MS = 30_000;

/**
 * How often the lock connection checks that it still holds the lock. A firewall or load
 * balancer can cut an idle connection without telling either side; PostgreSQL then frees
 * the lock while this server believes it still has it (the operating system would notice
 * only after hours). So the server asks, and treats no answer as a lost lock.
 */
export const PRESENCE_HEARTBEAT_MS = 5_000;
/** How long a check may take before the connection is taken as cut (no answer from a cut connection ever comes). */
export const PRESENCE_HEARTBEAT_TIMEOUT_MS = 2_000;
/**
 * How long stopping waits for the lock connection to close politely before dropping its
 * socket. A connection cut silently never answers, so without this bound the server's
 * shutdown would wait for ever whenever the cut happened since the last check.
 */
export const PRESENCE_STOP_GRACE_MS = 1_000;

/** Choices for tests; a running server always uses the defaults above. */
export interface ApiPresenceOptions {
  /** How often the lock is checked, in milliseconds. Default (also for 0 or less): PRESENCE_HEARTBEAT_MS. */
  heartbeatMs?: number;
}

/** Closes a connection without waiting for an answer that may never come: drops its socket. */
function dropSocket(client: pg.Client): void {
  (
    client as unknown as { connection?: { stream?: { destroy(): void } } }
  ).connection?.stream?.destroy();
}

/**
 * Holds the lock for the life of the server, and takes it again whenever the
 * connection is lost (a network blip, a database restart, an administrator
 * ending the session) or could not be made at start-up. `held()` is true only
 * while the lock really is held; the server refuses public API requests and
 * reports itself not ready while it is false, so a server that has lost its
 * lock cannot be moved under by `move-legacy` unseen: either the lock is held,
 * or the server is not serving. A silently cut connection is noticed by a
 * check every PRESENCE_HEARTBEAT_MS that must answer within
 * PRESENCE_HEARTBEAT_TIMEOUT_MS, so the server pauses within about 7 seconds;
 * a request already past the gate at that moment finishes normally.
 *
 * The check asks PostgreSQL's lock table whether this very session still holds
 * the shared lock, not just "select 1": it also catches a lock that was released
 * while the connection lives (a reconnect through a pooler that reset the session).
 */
export class ApiPresenceHolder {
  private client: pg.Client | null = null;
  private isHeld = false;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private waitMs = PRESENCE_RETRY_FIRST_MS;
  private readonly heartbeatMs: number;

  public constructor(
    private readonly connectionString: string,
    private readonly log: {
      warn(object: object, message: string): void;
      info(object: object, message: string): void;
    },
    options: ApiPresenceOptions = {},
  ) {
    const asked = options.heartbeatMs;
    this.heartbeatMs = asked !== undefined && asked > 0 ? asked : PRESENCE_HEARTBEAT_MS;
  }

  public held(): boolean {
    return this.isHeld;
  }

  /**
   * One first try, awaited so a healthy start-up holds the lock when it is ready, but for no
   * longer than the connect time (the lock itself waits while `move-legacy` runs); after that
   * it keeps trying on its own. Never throws: an unreachable database does not stop the start.
   */
  public async start(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.attempt(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PRESENCE_CONNECT_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Never hangs: closes the lock connection politely, but if no goodbye comes within
   * PRESENCE_STOP_GRACE_MS (a connection cut silently since the last check) drops its socket.
   */
  public async stop(): Promise<void> {
    this.stopped = true;
    this.isHeld = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.heartbeat) clearTimeout(this.heartbeat);
    this.timer = null;
    this.heartbeat = null;
    const client = this.client;
    this.client = null;
    if (!client) return;
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      client.end().catch(() => undefined),
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, PRESENCE_STOP_GRACE_MS);
      }),
    ]);
    clearTimeout(grace);
    dropSocket(client); // already closed after a polite goodbye, so this changes nothing then
  }

  private async attempt(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({
      connectionString: this.connectionString,
      keepAlive: true,
      connectionTimeoutMillis: PRESENCE_CONNECT_TIMEOUT_MS,
    });
    const lost = (reason: unknown) => {
      if (this.client !== client) return; // already handled
      this.client = null;
      this.isHeld = false;
      if (this.heartbeat) clearTimeout(this.heartbeat);
      // A cut connection never answers, so closing politely could wait for ever: drop the socket.
      dropSocket(client);
      void client.end().catch(() => undefined);
      this.log.warn({ err: reason }, "API server lock lost; public API paused until it is retaken");
      this.retryLater();
    };
    client.on("error", lost);
    client.on("end", () => lost(new Error("connection ended")));
    try {
      await client.connect();
      this.client = client;
      // Waits while `move-legacy` holds the lock exclusively: the server stays paused until it is done.
      await client.query("select pg_advisory_lock_shared($1)", [API_PRESENCE_LOCK]);
      if (this.stopped || this.client !== client) {
        await client.end().catch(() => undefined);
        return;
      }
      this.isHeld = true;
      this.beat(client, lost);
      if (this.waitMs !== PRESENCE_RETRY_FIRST_MS) {
        this.log.info({}, "API server lock retaken; public API served again");
      }
      this.waitMs = PRESENCE_RETRY_FIRST_MS;
    } catch (error) {
      if (this.client === client) this.client = null;
      await client.end().catch(() => undefined);
      if (!this.stopped) {
        this.log.warn(
          { err: error },
          "could not take the API server lock; public API paused, retrying",
        );
        this.retryLater();
      }
    }
  }

  /** Checks that this session still holds the lock; no answer, an error or no lock means lost. */
  private beat(client: pg.Client, lost: (reason: unknown) => void): void {
    this.heartbeat = setTimeout(() => {
      void (async () => {
        try {
          let giveUp: NodeJS.Timeout | undefined;
          const silence = new Promise<never>((_resolve, reject) => {
            giveUp = setTimeout(
              () => reject(new Error("no answer: the lock connection looks cut")),
              PRESENCE_HEARTBEAT_TIMEOUT_MS,
            );
          });
          const answer = await Promise.race([
            client.query(
              `select 1 from pg_locks where locktype = 'advisory' and objid = $1
               and mode = 'ShareLock' and granted and pid = pg_backend_pid()`,
              [API_PRESENCE_LOCK],
            ),
            silence,
          ]).finally(() => clearTimeout(giveUp));
          if (answer.rowCount === 0) throw new Error("the lock is no longer held");
          if (this.client === client) this.beat(client, lost);
        } catch (error) {
          lost(error);
        }
      })();
    }, this.heartbeatMs);
    this.heartbeat.unref();
  }

  private retryLater(): void {
    if (this.stopped || this.timer) return;
    const wait = this.waitMs;
    this.waitMs = Math.min(this.waitMs * 2, PRESENCE_RETRY_MAX_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.attempt();
    }, wait);
    this.timer.unref();
  }
}
