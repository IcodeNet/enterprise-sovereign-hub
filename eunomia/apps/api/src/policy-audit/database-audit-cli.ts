import process from "node:process";
import pg from "pg";
import { normalizedCliArgs } from "./cli-argv.js";
import { runPolicyAuditCliWithJsonExit } from "./cli-fail.js";
import {
  type DatabaseAuditCommand,
  resolveDatabaseAnchorPath,
  runDatabaseAuditCommand,
} from "./database-audit.js";
import { PostgresPolicyAuditStore } from "./postgres-policy-audit-store.js";

/** pnpm --filter @eunomia/api policy-audit:db <verify | anchor | verify-anchor> [--anchor <file>] */
const COMMANDS: DatabaseAuditCommand[] = ["verify", "anchor", "verify-anchor"];

await runPolicyAuditCliWithJsonExit("database audit check", async () => {
  const args = normalizedCliArgs(process.argv.slice(2));
  const command = args[0] as DatabaseAuditCommand;
  if (!COMMANDS.includes(command)) {
    throw new Error(`usage: policy-audit:db <${COMMANDS.join(" | ")}> [--anchor <file>]`);
  }
  const anchorFlag = args.indexOf("--anchor");
  const anchorPath = resolveDatabaseAnchorPath(anchorFlag >= 0 ? args[anchorFlag + 1] : undefined);
  const databaseUrl = (process.env.EUNOMIA_DATABASE_URL ?? "").trim();
  if (databaseUrl === "") {
    throw new Error(
      "EUNOMIA_DATABASE_URL is not set: the database audit log needs the PostgreSQL address",
    );
  }
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    return await runDatabaseAuditCommand(command, {
      store: new PostgresPolicyAuditStore(pool),
      anchorPath,
    });
  } finally {
    await pool.end();
  }
});
