/**
 * pnpm --filter @eunomia/api erase-customer --customer=<id> [--yes]
 * A customer's deletion request (roadmap 19). Without --yes it is a dry run:
 * it says what would be erased and deletes nothing. With --yes it erases
 * the customer from every table in one transaction. Needs the database
 * (EUNOMIA_DATABASE_URL); file stores are for development only.
 */
import pg from "pg";
import { eraseCustomer } from "../privacy/erase-customer.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const customerId = arg("customer");
const yes = process.argv.includes("--yes");
const url = process.env.EUNOMIA_DATABASE_URL;

if (!customerId) {
  console.error("Name the customer: --customer=<id>");
  process.exit(2);
}
if (!url) {
  console.error("EUNOMIA_DATABASE_URL is not set: erasure works on the database only.");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const report = await eraseCustomer(pool, customerId, { dryRun: !yes });
  const verb = yes ? "Erased" : "Would erase (dry run, nothing deleted)";
  console.log(`${verb} for ${customerId}:`);
  for (const [table, rows] of Object.entries(report.rows)) console.log(`  ${table}: ${rows}`);
  for (const kept of report.kept) console.log(`  kept ${kept.table}: ${kept.rows} (${kept.why})`);
  console.log(
    `  Langfuse: ${report.langfuseTraces} trace(s) of this customer to remove there by id; never done from here.`,
  );
  if (!yes) console.log("Run again with --yes to erase.");
} finally {
  await pool.end();
}
