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
 * Holds the lock for the life of the server, and takes it again whenever the
 * connection is lost (a network blip, a database restart, an administrator
 * ending the session) or could not be made at start-up. `held()` is true only
 * while the lock really is held; the server refuses public API requests and
 * reports itself not ready while it is false, so a server that has lost its
 * lock cannot be moved under by `move-legacy` unseen: either the lock is held,
 * or the server is not serving.
 */
export class ApiPresenceHolder {
  private client: pg.Client | null = null;
  private isHeld = false;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private waitMs = PRESENCE_RETRY_FIRST_MS;

  public constructor(
    private readonly connectionString: string,
    private readonly log: {
      warn(object: object, message: string): void;
      info(object: object, message: string): void;
    },
  ) {}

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

  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.isHeld = false;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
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
