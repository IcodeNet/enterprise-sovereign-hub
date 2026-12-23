/**
 * Starts the fictional records server for an installation, on loopback only:
 * `pnpm records:brookfield` (port 8790). The API then reaches it with
 * EUNOMIA_TOOLS_LOCAL_HOSTS=records.brookfield.example=127.0.0.1:8790 and
 * the same BROOKFIELD_TOOLS_SIGNING_KEY. Local development only.
 *
 * A savings installation (`pnpm records:tidewell`, port 8791) gets the
 * fictional savings platform instead: the sample customers' accounts and
 * products as its data reads, and giving notice (dev/savings-platform.ts),
 * at the paths its tools.json binds. A council installation that binds
 * reportMissedBin also gets the fictional council's collections and its
 * missed-bin report (dev/council-platform.ts), from its bin-day rounds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { installationSettings } from "../domain/domain-pack.js";
import { createRecordsServer, readRecordsFolder } from "../dev/records-server.js";
import { giveNoticeHandler, savingsPlatformFiles } from "../dev/savings-platform.js";
import { councilHandlers } from "../dev/council-platform.js";

const installation = process.argv[2] ?? "brookfield";
const savings =
  installationSettings({ ...process.env, EUNOMIA_INSTALLATION: installation }).domain === "savings";
const port = Number(process.env.EUNOMIA_RECORDS_PORT ?? (savings ? 8791 : 8790));
const secretName = `${installation.toUpperCase()}_TOOLS_SIGNING_KEY`;
const secret = process.env[secretName] ?? "";
if (process.env.NODE_ENV === "production") {
  console.error("The records server is fictional data for local development; not in production.");
  process.exit(1);
}
if (secret.length < 32) {
  console.error(`Set ${secretName} (at least 32 characters), the same value the API uses.`);
  process.exit(1);
}
/** The paths this installation's tools.json binds, so the server answers where the API calls. */
const tools = JSON.parse(readFileSync(join(CLIENTS_DIR, installation, "tools.json"), "utf8")) as {
  tools: Record<string, { url: string }>;
};
const pathOf = (tool: string): string => new URL(tools.tools[tool]!.url).pathname;
const files = savings
  ? savingsPlatformFiles({ accounts: pathOf("listAccounts"), products: pathOf("listProducts") })
  : readRecordsFolder(join(CLIENTS_DIR, installation, "records"));
/** The council's rounds: each resident's collection day, from its bin-day records. */
const collectionDays = Object.fromEntries(
  Object.entries(files.find((file) => file.tool === "getBinDay")?.customers ?? {}).map(
    ([customerId, record]) => [customerId, (record as { collectionDay: string }).collectionDay],
  ),
);
const council =
  !savings && "reportMissedBin" in tools.tools
    ? councilHandlers(
        { collections: pathOf("listRecentCollections"), report: pathOf("reportMissedBin") },
        { collectionDays },
      )
    : null;
const writes = savings
  ? [giveNoticeHandler(pathOf("giveNotice"))]
  : council
    ? [council.collections, council.report]
    : [];
createRecordsServer({ secret, files, writes }).listen(port, "127.0.0.1", () => {
  console.log(
    `${installation} records on http://127.0.0.1:${port}: ${[...files, ...writes].map((f) => f.path).join(", ")}`,
  );
});
