/**
 * Names the PostgreSQL connections of Eunomia's programs, so one program can
 * see whether another is connected (pg_stat_activity lists every session with
 * its application_name). The name is set on each new connection with a
 * command, not as a connection setting: a setting in EUNOMIA_DATABASE_URL
 * would win over the pool's own, and a connection that silently kept another
 * name would hide a running server from the check in `platform-key move-legacy`.
 */
import type { Pool } from "pg";

/** Every API server's connections. `platform-key move-legacy` refuses while any are open. */
export const API_APPLICATION_NAME = "eunomia-api";
/** The platform-key command line tool's own connections. */
export const KEY_TOOL_APPLICATION_NAME = "eunomia-platform-key";

export function nameConnections<P extends Pool>(pool: P, name: string): P {
  pool.on("connect", (client) => {
    // Queued ahead of the first query the pool hands this connection to.
    void client.query(`set application_name = '${name}'`).catch(() => undefined);
  });
  return pool;
}
