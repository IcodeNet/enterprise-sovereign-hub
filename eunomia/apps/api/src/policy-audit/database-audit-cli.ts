import process from "node:process";
import pg from "pg";
import { consumePathValueFlag, normalizedCliArgs, parseSinglePathCliArgs } from "./cli-argv.js";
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
  const [command, ...rest] = normalizedCliArgs(process.argv.slice(2));
  if (!COMMANDS.includes(command as DatabaseAuditCommand)) {
    throw new Error(`usage: policy-audit:db <${COMMANDS.join(" | ")}> [--anchor <file>]`);
  }
  // Strict on purpose: a missing value or a misspelled flag must not quietly
  // fall back to the default anchor file.
  let anchorArg: string | undefined;
  const positional = parseSinglePathCliArgs(rest, (args, index) =>
    consumePathValueFlag(args, index, "--anchor", (value) => {
      anchorArg = value;
    }),
  );
  if (positional.length > 0) {
    throw new Error(`unexpected argument: ${positional[0]}`);
  }
  const anchorPath = resolveDatabaseAnchorPath(anchorArg);
  const databaseUrl = (process.env.EUNOMIA_DATABASE_URL ?? "").trim();
  if (databaseUrl === "") {
    throw new Error(
      "EUNOMIA_DATABASE_URL is not set: the database audit log needs the PostgreSQL address",
    );
  }
  // An unreachable host fails within 5 seconds instead of hanging.
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  try {
    return await runDatabaseAuditCommand(command as DatabaseAuditCommand, {
      store: new PostgresPolicyAuditStore(pool),
      anchorPath,
    });
  } finally {
    await pool.end();
  }
});
