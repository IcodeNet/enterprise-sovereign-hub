/**
 * The upgrade check (E12, item 10 of section 4 in
 * docs/industrialisation/22-e12-packaging-inventory.md): an older release
 * writes data through the partner API, and this version must start on the same
 * database and still read it, and keep taking new writes.
 *
 *   node scripts/upgrade-check.mjs                 # from the E00 baseline to this workspace
 *   node scripts/upgrade-check.mjs --from <ref>    # from another commit, branch or tag
 *   node scripts/upgrade-check.mjs --help
 *   pnpm upgrade:check                             # the same, through pnpm
 *
 * What it does, in order:
 *
 * 1. Refuses to run if a model key is set, as the clean-install check does
 *    (scripts/clean-install.mjs), and passes none of the shell's database
 *    settings on to anything it starts.
 * 2. Makes a fresh checkout of the older release (a git worktree under the
 *    temporary folder; `git fetch --depth 1` first if this clone does not have
 *    it) and installs it with `pnpm install --frozen-lockfile`. The older API
 *    runs from source, as its image did, so nothing is built.
 * 3. Starts a throwaway PostgreSQL and the older API on it, offline
 *    (scripts/offline-harness.mjs), makes a platform key with the older
 *    `platform-key create` (with `--partner=upgrade-check-partner` when that
 *    release's tool takes a partner, and then `grant-customer` for the demo
 *    customer when it has grants: sourcePlan), and through the partner API
 *    (`/public/v1`): starts conversation A and sends it one message, and
 *    starts conversation B and finishes it. It reads both back and keeps what
 *    it read.
 * 4. Stops the older API, and writes down the database's tables and columns,
 *    each table's row count and every row's primary key, and whether the
 *    partner already has the customer's grant.
 * 5. Starts this workspace's API on the same database (its stores upgrade the
 *    tables when they start) and checks:
 *    - `/ready` says ready, with its stores in the database;
 *    - straight after that start, before the check writes anything, no table
 *      holds fewer rows and no row the older release wrote is missing (found
 *      by its primary key); checked again at the end;
 *    - no table or column the older release made has gone, or changed type;
 *    - the older key still signs in, and A and B read back with every field the
 *      older release returned, unchanged (new fields may be added);
 *    - the same message sent again gets the stored reply, marked
 *      `idempotent-replayed: true`, and runs nothing twice;
 *    - a new message in A, and a new conversation C with a message, are served;
 *    - `platform-key list-customers --partner=<the key's partner>` (this
 *      version's tool) lists the demo customer. From a release without
 *      grants, the partner is "legacy" (or upgrade-check-partner, if keys
 *      already had partners) and the grant must be one the upgrade made once
 *      with the partner_customers table (docs/public-api.md, "Customers a
 *      partner may act for", the first "Upgrading" note); from a release with
 *      grants, it must be the grant the older release recorded, kept.
 * 6. Prints each step's time (also to the GitHub step summary when there is
 *    one), stops the API and the database and removes the checkout, on
 *    success, failure or Ctrl+C, and only then says whether the check passed.
 *
 * "This version" is this workspace as it is on disk (uncommitted changes
 * included), with its own install: run `pnpm install --frozen-lockfile` first.
 * The check needs git, pnpm, network access to the package registry (for the
 * older install, and to fetch the older commit if it is missing), and
 * PostgreSQL's server programs (initdb and pg_ctl). No Docker. Only its pure
 * parts are unit-tested (scripts/upgrade-check.test.mjs, in `pnpm test`).
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  childEnvironment,
  finalReport,
  parseCreatedKey,
  readyProblems,
  renderSummary,
  runCommand,
} from "./clean-install.mjs";
import {
  API_DIR,
  LOAD_CUSTOMER_ID,
  MODEL_KEY_NAMES,
  WORKSPACE,
  assertOfflineEnv,
  createCleanups,
  gitConditions,
  run,
  startApi,
  startThrowawayDatabase,
} from "./offline-harness.mjs";

/**
 * The release upgraded from when --from is not given: commit 12a5548, the head
 * of `industrialisation/eunomia` that doc 12 (docs/industrialisation/12-e00-baseline-gates.md)
 * records as the E00 baseline of 9 December 2026. Doc 22 names its tag,
 * `baseline-2026-12-09`, but that tag is no longer on GitHub (only `book` is,
 * checked 23 December 2026), so the commit is named in full. Replace it with
 * the last released version's tag once releases exist (doc 22, items 13 and 14).
 */
export const DEFAULT_FROM = "12a5548b585acdd085c28663b2ef72e5780e7d3f";
/** The name recorded with the check's key in the older release. */
export const CHECK_KEY_NAME = "upgrade check";
/** The partner every key made before partners existed belongs to after the upgrade. */
export const LEGACY_PARTNER_ID = "legacy";
/** The partner the check names when the older release's keys need one (`create --partner`). */
export const CHECK_PARTNER_ID = "upgrade-check-partner";
/** Where the older release's key tool is, relative to its eunomia/ folder. */
export const PLATFORM_KEY_SOURCE = "apps/api/src/scripts/platform-key.ts";
/** The demo customer every conversation is for; the default installation has an account for it. */
export const CHECK_CUSTOMER_ID = LOAD_CUSTOMER_ID;
/** A question the default (savings) installation answers offline from its product list. */
export const CHECK_MESSAGE = "What savings products do you have?";
/** The ids the check chooses, as a partner would (docs/public-api.md, "Retries"). */
export const IDS = {
  conversationA: "upgrade-check-a",
  messageA1: "upgrade-check-a-1",
  messageA2: "upgrade-check-a-2",
  conversationB: "upgrade-check-b",
  conversationC: "upgrade-check-c",
  messageC1: "upgrade-check-c-1",
};
/** The reply's outcome when a turn was answered. */
export const SERVED = "reply_served";

export const USAGE = `Usage: node scripts/upgrade-check.mjs [options]

  --from <ref>     The older release to upgrade from: a commit, branch or tag
                   (default ${DEFAULT_FROM.slice(0, 7)}, the E00 baseline of 9 Dec 2026)
  --pg-bin <dir>   Folder holding initdb and pg_ctl (default: pg_config --bindir)
  --help           Show this text

The newer side is this workspace as it is on disk; run pnpm install --frozen-lockfile first.
Model keys (${MODEL_KEY_NAMES.join(", ")}) must be empty; the script refuses to run otherwise.`;

/** Reads the command line; throws with a plain message on anything it does not know. */
export function parseArgs(argv) {
  const options = { from: DEFAULT_FROM, pgBinDir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (flag !== "--from" && flag !== "--pg-bin") throw new Error(`unknown option ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("-")) {
      throw new Error(`${flag} needs a value`);
    }
    index += 1;
    if (flag === "--from") options.from = value.trim();
    else options.pgBinDir = value;
  }
  return options;
}

/**
 * What is missing or different in `after` compared with `before`, as plain
 * sentences naming the field's path (empty when nothing is). Every field
 * `before` has must be in `after` with the same value; `after` may have more
 * fields (an addition, which the partner API's versioning rule allows). Lists
 * must keep their length, each entry compared the same way.
 */
export function lostOrChanged(before, after, path = "") {
  const where = path === "" ? "the answer" : path;
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [`${where} is no longer a list`];
    if (after.length !== before.length) {
      return [`${where} had ${before.length} entries and now has ${after.length}`];
    }
    return before.flatMap((entry, index) =>
      lostOrChanged(entry, after[index], `${path}[${index}]`),
    );
  }
  if (before !== null && typeof before === "object") {
    if (after === null || typeof after !== "object" || Array.isArray(after)) {
      return [`${where} is no longer an object`];
    }
    return Object.keys(before).flatMap((key) => {
      const child = path === "" ? key : `${path}.${key}`;
      if (!(key in after)) return [`${child} is missing`];
      return lostOrChanged(before[key], after[key], child);
    });
  }
  return Object.is(before, after)
    ? []
    : [`${where} was ${JSON.stringify(before)} and is now ${JSON.stringify(after)}`];
}

/** A column's name with its table's, as "table.column". */
const columnKey = (row) => `${row.table}.${row.column}`;

/**
 * Compares two schema snapshots (lists of { table, column, type }, from
 * information_schema.columns). Upgrades in this project only add tables and
 * columns (each store's "create table if not exists" and "add column if not
 * exists" at start-up), so a table or column that has gone, or whose type
 * changed, is a problem. Additions are listed for the report.
 */
export function compareSchemas(before, after) {
  const key = columnKey;
  const afterByKey = new Map(after.map((row) => [key(row), row]));
  const beforeKeys = new Set(before.map(key));
  const beforeTables = new Set(before.map((row) => row.table));
  const afterTables = new Set(after.map((row) => row.table));
  const problems = [];
  for (const table of [...beforeTables].sort()) {
    if (!afterTables.has(table)) problems.push(`table ${table} was dropped`);
  }
  for (const row of [...before].sort((a, b) => key(a).localeCompare(key(b)))) {
    if (!afterTables.has(row.table)) continue;
    const now = afterByKey.get(key(row));
    if (!now) problems.push(`column ${key(row)} was dropped`);
    else if (now.type !== row.type) {
      problems.push(`column ${key(row)} changed type from ${row.type} to ${now.type}`);
    }
  }
  const addedTables = [...afterTables].filter((table) => !beforeTables.has(table)).sort();
  const addedColumns = after
    .filter((row) => beforeTables.has(row.table) && !beforeKeys.has(key(row)))
    .map(key)
    .sort();
  return { problems, addedTables, addedColumns };
}

/**
 * Compares row counts per table ({ table: count }) before and after the
 * upgrade. A start only adds and fills, and the check itself only adds, so a
 * table with fewer rows afterwards (or gone) lost data. Tables that grew are
 * listed for the report, as "table before->after".
 */
export function compareRowCounts(before, after) {
  const problems = [];
  const grew = [];
  for (const table of Object.keys(before).sort()) {
    if (!(table in after)) {
      if (before[table] > 0)
        problems.push(`table ${table} had ${before[table]} row(s) and is gone`);
      continue;
    }
    if (after[table] < before[table]) {
      problems.push(`table ${table} had ${before[table]} row(s) and now has ${after[table]}`);
    } else if (after[table] > before[table]) {
      grew.push(`${table} ${before[table]}->${after[table]}`);
    }
  }
  const total = Object.values(before).reduce((sum, n) => sum + n, 0);
  return {
    problems,
    summary:
      `${total} in ${Object.keys(before).length} table(s) before, none fewer after` +
      (grew.length > 0 ? `; grew: ${grew.join(", ")}` : ""),
  };
}

/**
 * Tables whose rows the API deletes by design once they are old enough: the
 * rate limiter's record of recent requests (apps/api/src/shared/rate-limit.ts)
 * drops a request once it has left the one-minute window, and a subject's
 * window once it is idle. A row gone from these is not data lost, so
 * missingRows does not look for them; their row counts are still compared.
 */
export const ROWS_THAT_EXPIRE = new Set(["rate_limit_hits", "rate_limit_windows"]);

/**
 * Rows the older release left that are missing later, found by each table's
 * primary key (the column or columns that name one row). `before.keys` and
 * `after.keys` map a table to its rows' keys, as text; a table with no primary
 * key is not listed and is covered by the row counts only. A count alone can
 * be fooled: one old row lost and two new rows added still looks like growth.
 */
export function missingRows(before, after) {
  const problems = [];
  for (const table of Object.keys(before.keys).sort()) {
    if (ROWS_THAT_EXPIRE.has(table)) continue;
    const now = new Set(after.keys[table] ?? []);
    const lost = before.keys[table].filter((key) => !now.has(key));
    if (lost.length > 0) {
      const shown = lost.slice(0, 5).join(", ") + (lost.length > 5 ? ", ..." : "");
      problems.push(
        `table ${table} lost ${lost.length} row(s) the older release wrote (primary key ${shown})`,
      );
    }
  }
  return problems;
}

/** Each problem, prefixed with when it was seen. */
const labelled = (when, list) => list.map((problem) => `${when}: ${problem}`);

/**
 * Everything that shows rows were lost: the database as the older release left
 * it (`before`) against the database straight after this version started on
 * it, before the check writes anything new (`afterStart`), and against the
 * database at the end (`atEnd`). Each is { counts, keys } (compareRowCounts,
 * missingRows). The first comparison is the one that matters: from then on the
 * check's own new messages add rows (traces, turns, replies kept for retries)
 * that could hide lost ones in a count. The second still catches rows lost
 * later, for example by a migration a store runs on first use; a lost row is
 * named in both when both see it.
 */
export function preservationProblems(before, afterStart, atEnd) {
  const start = "straight after the upgrade";
  const end = "at the end of the check";
  return [
    ...labelled(start, compareRowCounts(before.counts, afterStart.counts).problems),
    ...labelled(start, missingRows(before, afterStart)),
    ...labelled(end, compareRowCounts(before.counts, atEnd.counts).problems),
    ...labelled(end, missingRows(before, atEnd)),
  ];
}

/**
 * What the older release's key tool can do, read from its source
 * (PLATFORM_KEY_SOURCE): whether `create` takes `--partner` (releases from
 * when partners owned their data; the E00 baseline does not) and whether it
 * has `grant-customer` (releases from when a partner may only act for
 * customers it was granted, issue #49).
 */
export function sourceCapabilities(platformKeySource) {
  const usage = platformKeySource.split("\n").filter((line) => /platform-key create\b/.test(line));
  return {
    partnerAware: usage.some((line) => /--partner\b/.test(line)),
    grants: /\bgrant-customer\b/.test(platformKeySource),
  };
}

/**
 * How the check sets the older release up, to match what that release can do:
 *
 * - Before partners: a key with a name only. The upgrade gives it, and its
 *   conversations, to the partner "legacy", and the one-time grant (made with
 *   the partner_customers table) allows "legacy" the customer.
 * - Partners but no grants: a key for CHECK_PARTNER_ID. The same one-time grant
 *   must allow that partner, not "legacy", the customer.
 * - Partners and grants: a key for CHECK_PARTNER_ID, and `grant-customer`
 *   before the first write (the older API refuses a customer it was not
 *   granted). The table already exists, so the one-time grant does not run:
 *   the upgrade must keep the grant, not make it.
 *
 * `grant` names which of the two the check expects: "made" or "kept".
 */
export function sourcePlan({ partnerAware, grants }) {
  const partnerId = partnerAware ? CHECK_PARTNER_ID : LEGACY_PARTNER_ID;
  return {
    partnerId,
    createArgs: [
      "create",
      `--name=${CHECK_KEY_NAME}`,
      ...(partnerAware ? [`--partner=${partnerId}`] : []),
    ],
    grantArgs: grants
      ? ["grant-customer", `--partner=${partnerId}`, `--customer=${CHECK_CUSTOMER_ID}`]
      : null,
    grant: grants ? "kept" : "made",
  };
}

/**
 * Whether the grant for the check's customer came through the upgrade as the
 * plan expects. `before` is what the database held when the older release
 * stopped: null when it had no partner_customers table, otherwise whether the
 * table had the row (plan.partnerId, CHECK_CUSTOMER_ID). `after` is whether
 * this version's `list-customers --partner=<plan.partnerId>` lists the customer.
 */
export function grantProblems(plan, { before, after }) {
  const who = `partner ${plan.partnerId} and customer ${CHECK_CUSTOMER_ID}`;
  const problems = [];
  if (plan.grant === "made") {
    if (before !== null) {
      problems.push(
        `the older release already had the partner_customers table, so the upgrade's one-time grant could not be tested (the check expected a release without grants)`,
      );
    }
    if (!after) {
      problems.push(
        `the upgrade did not grant ${who} of its existing conversations (the one-time grant made with the partner_customers table)`,
      );
    }
  } else {
    if (before !== true) {
      problems.push(`the older release did not record the grant for ${who} before the upgrade`);
    }
    if (!after) problems.push(`the upgrade lost the grant for ${who} that the older release kept`);
  }
  return problems;
}

/**
 * Whether `platform-key list-customers` printed `customerId` as granted: one
 * line per customer, starting with the id in double quotes (docs/public-api.md).
 */
export function listsCustomer(stdout, customerId) {
  const quoted = JSON.stringify(customerId);
  return stdout.split("\n").some((line) => line.trimStart().startsWith(`${quoted} `));
}

/** Throws unless a partner API answer has the expected status; the message names the call. */
export function expectStatus(label, response, expected) {
  if (response.status !== expected) {
    throw new Error(
      `${label}: expected HTTP ${expected}, got ${response.status}: ${JSON.stringify(response.body)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Everything below starts processes or talks to them; it is exercised by
// running the script.
// ---------------------------------------------------------------------------

const cleanups = createCleanups();

/** One partner API call with the platform key; returns status, a few headers and the JSON body. */
async function partnerCall(baseUrl, secret, method, path, body) {
  const response = await fetch(`${baseUrl}/public/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${secret}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text === "" ? null : JSON.parse(text);
  } catch {
    json = text;
  }
  return {
    status: response.status,
    replayed: response.headers.get("idempotent-replayed") === "true",
    body: json,
  };
}

/**
 * The commit for `ref`, fetching it from origin if this clone does not have
 * it. A shallow clone (CI's, for one) fetches only that commit (depth 1); a
 * full clone fetches it normally, because --depth would make it shallow.
 */
function resolveCommit(ref, repoRoot) {
  try {
    return run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: repoRoot });
  } catch {
    const shallow =
      run("git", ["rev-parse", "--is-shallow-repository"], { cwd: repoRoot }) === "true";
    console.log(
      `${ref} is not in this clone; fetching it from origin${shallow ? " (depth 1)" : ""}`,
    );
    run("git", ["fetch", ...(shallow ? ["--depth", "1"] : []), "origin", ref], { cwd: repoRoot });
    return run("git", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { cwd: repoRoot });
  }
}

/** Makes the older release's checkout and registers its removal; returns its eunomia/ folder. */
function olderCheckout(ref) {
  const repoRoot = run("git", ["rev-parse", "--show-toplevel"], { cwd: WORKSPACE });
  const commit = resolveCommit(ref, repoRoot);
  const folder = mkdtempSync(join(os.tmpdir(), "eunomia-upgrade-from-"));
  const checkout = join(folder, "checkout");
  cleanups.add({
    name: `the older release's checkout in ${folder}`,
    sync: () => {
      try {
        run("git", ["worktree", "remove", "--force", checkout], { cwd: repoRoot });
      } catch {
        // Not made yet, or already gone; the folder is removed below either way.
      } finally {
        rmSync(folder, { recursive: true, force: true });
        run("git", ["worktree", "prune"], { cwd: repoRoot });
      }
    },
  });
  run("git", ["worktree", "add", "--detach", checkout, commit], { cwd: repoRoot });
  return { commit, eunomiaDir: join(checkout, "eunomia") };
}

/** Every column of every table in the database's public schema. */
async function schemaSnapshot(databaseUrl) {
  // pg is the API's own dependency, so it is loaded from there.
  const pg = createRequire(join(API_DIR, "package.json"))("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      `select table_name as table, column_name as column, data_type as type
         from information_schema.columns
        where table_schema = 'public'
        order by table_name, column_name`,
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** A name from the catalogue, quoted as an SQL identifier. */
const quoteIdentifier = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * How many rows each table in the database's public schema holds, and the
 * primary key of every row, as text (for missingRows). `keyColumns` is the
 * primary key columns per table to read; by default each table's own, from the
 * catalogue. Later snapshots pass the first one's, so a row is found by the
 * same columns even if a table's key were ever widened.
 */
async function rowSnapshot(databaseUrl, keyColumns = null) {
  const pg = createRequire(join(API_DIR, "package.json"))("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows: tables } = await client.query(
      `select table_name as table from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
    );
    let columns = keyColumns;
    if (columns === null) {
      const { rows: keyRows } = await client.query(
        `select c.relname as table, a.attname as column
           from pg_index i
           join pg_class c on c.oid = i.indrelid
           join pg_namespace n on n.oid = c.relnamespace
           join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey::int2[])
          where i.indisprimary and n.nspname = 'public'
          order by c.relname, array_position(i.indkey::int2[], a.attnum)`,
      );
      columns = {};
      for (const { table, column } of keyRows) (columns[table] ??= []).push(column);
    }
    const counts = {};
    const keys = {};
    for (const { table } of tables) {
      const quoted = quoteIdentifier(table);
      const { rows } = await client.query(`select count(*)::int as n from public.${quoted}`);
      counts[table] = rows[0].n;
      if (columns[table]) {
        const list = columns[table].map(quoteIdentifier).join(", ");
        const { rows: found } = await client.query(
          `select json_build_array(${list})::text as key from public.${quoted}`,
        );
        keys[table] = found.map((row) => row.key);
      }
    }
    return { counts, keys, keyColumns: columns };
  } finally {
    await client.end();
  }
}

/**
 * Whether the partner_customers table holds (partnerId, customerId): null when
 * the table does not exist (a release from before grants).
 */
async function grantRecorded(databaseUrl, partnerId, customerId) {
  const pg = createRequire(join(API_DIR, "package.json"))("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      "select to_regclass('public.partner_customers') is not null as present",
    );
    if (!rows[0].present) return null;
    const found = await client.query(
      "select 1 from public.partner_customers where partner_id = $1 and customer_id = $2",
      [partnerId, customerId],
    );
    return found.rowCount === 1;
  } finally {
    await client.end();
  }
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    assertOfflineEnv(process.env);
  } catch (error) {
    console.error(error.message);
    console.error(`\n${USAGE}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (stopping) {
        cleanups.sync();
        process.exit(130);
      }
      stopping = true;
      console.error(`\n${signal}: stopping the API and the database, removing the checkout...`);
      cleanups.run().finally(() => process.exit(130));
    });
  }
  process.on("exit", () => cleanups.sync());

  const steps = [];
  const timed = async (name, action) => {
    // After a Ctrl+C or SIGTERM nothing new starts, even if the step before
    // returned (its command was stopped) before the process exits.
    if (cleanups.stopping) throw new Error(`stopping: "${name}" was not started`);
    console.log(`\n== ${name}`);
    const startedAt = performance.now();
    const result = await action();
    steps.push({ name, ms: performance.now() - startedAt });
    return result;
  };
  const env = childEnvironment(process.env);
  const workspace = gitConditions();
  if (!workspace.workingTreeClean) {
    console.log(
      `Note: this workspace has uncommitted changes; they are part of "this version" (${workspace.commit} plus those changes).`,
    );
  }

  const older = await timed("Older release: fresh checkout", () => olderCheckout(options.from));
  console.log(`Checked out ${older.commit} into ${older.eunomiaDir}`);
  let olderKeyTool;
  try {
    olderKeyTool = readFileSync(join(older.eunomiaDir, PLATFORM_KEY_SOURCE), "utf8");
  } catch (error) {
    throw new Error(
      `the older release has no ${PLATFORM_KEY_SOURCE}, so it has no partner API keys to upgrade from`,
      { cause: error },
    );
  }
  const plan = sourcePlan(sourceCapabilities(olderKeyTool));
  console.log(
    `Older key tool: ${plan.createArgs.length > 2 ? `keys for partner ${plan.partnerId}` : "keys without a partner (they become legacy)"}; ` +
      `${plan.grantArgs ? "grants the customer before writing, and the upgrade must keep that grant" : "no grants, so the upgrade's one-time grant must make one"}`,
  );
  await timed("Older release: pnpm install --frozen-lockfile", () =>
    runCommand("pnpm", ["install", "--frozen-lockfile"], { cwd: older.eunomiaDir, env, cleanups }),
  );

  const database = await timed("Throwaway PostgreSQL", () =>
    startThrowawayDatabase(options.pgBinDir, cleanups, { folderPrefix: "eunomia-upgrade-db-" }),
  );
  const toolEnv = childEnvironment(process.env, { EUNOMIA_DATABASE_URL: database.url });
  const platformKey = (eunomiaDir, args) =>
    runCommand("pnpm", ["--silent", "--filter", "@eunomia/api", "platform-key", ...args], {
      cwd: eunomiaDir,
      env: toolEnv,
      capture: true,
      cleanups,
    }).catch((error) => {
      // stderr only: stdout of `create` would hold the secret.
      throw new Error(`${error.message}\n${error.stderr}`, { cause: error });
    });

  const olderApiDir = join(older.eunomiaDir, "apps/api");
  // The E00 baseline's /ready checks the default file paths of the approval,
  // trace and policy audit stores even when those stores are in the database,
  // and answers "folder not writable" until apps/api/data exists (it is not in
  // git). The records themselves go to the database; only the check needs the folder.
  mkdirSync(join(olderApiDir, "data"), { recursive: true });
  const olderApi = await timed("Older release: API start, until /ready", () =>
    startApi(database.url, null, cleanups, { apiDir: olderApiDir }),
  );
  const key = await timed("Older release: platform key", async () => {
    const created = parseCreatedKey((await platformKey(older.eunomiaDir, plan.createArgs)).stdout);
    console.log(`Made key ${created.keyId} with the older tool (secret not shown)`);
    if (plan.grantArgs) {
      await platformKey(older.eunomiaDir, plan.grantArgs);
      console.log(`Granted partner ${plan.partnerId} the customer ${CHECK_CUSTOMER_ID}`);
    }
    return created;
  });

  const call = (api, method, path, body) =>
    partnerCall(api.baseUrl, key.secret, method, path, body);
  const written = await timed("Older release: write through the partner API", async () => {
    const startA = await call(olderApi, "POST", "/conversations", {
      id: IDS.conversationA,
      customer_id: CHECK_CUSTOMER_ID,
      channel: "web",
    });
    expectStatus("start conversation A", startA, 201);
    const reply = await call(olderApi, "POST", `/conversations/${IDS.conversationA}/messages`, {
      id: IDS.messageA1,
      body: CHECK_MESSAGE,
    });
    expectStatus("message in A", reply, 200);
    if (reply.body?.outcome !== SERVED) {
      throw new Error(`the older release's reply was "${reply.body?.outcome}", not ${SERVED}`);
    }
    const startB = await call(olderApi, "POST", "/conversations", {
      id: IDS.conversationB,
      customer_id: CHECK_CUSTOMER_ID,
      channel: "web",
    });
    expectStatus("start conversation B", startB, 201);
    expectStatus(
      "finish conversation B",
      await call(olderApi, "PUT", `/conversations/${IDS.conversationB}/finish`),
      200,
    );
    const readA = await call(olderApi, "GET", `/conversations/${IDS.conversationA}`);
    expectStatus("read A", readA, 200);
    const readB = await call(olderApi, "GET", `/conversations/${IDS.conversationB}`);
    expectStatus("read B", readB, 200);
    console.log(
      `A: ${readA.body.turns?.length ?? 0} turn(s), reply ${reply.body.outcome}; B: ${readB.body.status}`,
    );
    return { reply: reply.body, a: readA.body, b: readB.body };
  });

  await timed("Older release: API stop", () => olderApi.stop());
  // After the stop, so nothing the older API still had to write is missed.
  const schemaBefore = await schemaSnapshot(database.url);
  const rowsBefore = await rowSnapshot(database.url);
  const grantBefore = await grantRecorded(database.url, plan.partnerId, CHECK_CUSTOMER_ID);

  const newerApi = await timed(
    "This version: API start on the same database, until /ready",
    async () => {
      const started = await startApi(database.url, null, cleanups);
      const response = await fetch(`${started.baseUrl}/ready`);
      const notReady = readyProblems(await response.json().catch(() => null));
      if (notReady.length > 0) throw new Error(notReady.join("\n"));
      return started;
    },
  );
  // Before the check writes anything: its new messages add rows that could hide lost ones.
  const rowsAfterStart = await rowSnapshot(database.url, rowsBefore.keyColumns);

  const problems = [];
  // Each check is recorded on its own: a failed call is written down and the
  // next check still runs, so one run names every problem it can find.
  const check = async (action) => {
    try {
      await action();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  };
  await timed("This version: read the older data, write new data", async () => {
    await check(async () => {
      const readA = await call(newerApi, "GET", `/conversations/${IDS.conversationA}`);
      expectStatus("read A after the upgrade", readA, 200);
      problems.push(...lostOrChanged(written.a, readA.body).map((p) => `conversation A: ${p}`));
    });
    await check(async () => {
      const readB = await call(newerApi, "GET", `/conversations/${IDS.conversationB}`);
      expectStatus("read B after the upgrade", readB, 200);
      problems.push(...lostOrChanged(written.b, readB.body).map((p) => `conversation B: ${p}`));
    });
    await check(async () => {
      const replay = await call(newerApi, "POST", `/conversations/${IDS.conversationA}/messages`, {
        id: IDS.messageA1,
        body: CHECK_MESSAGE,
      });
      expectStatus("the same message again", replay, 200);
      if (!replay.replayed) {
        problems.push("the same message sent again was not marked idempotent-replayed: true");
      }
      problems.push(
        ...lostOrChanged(written.reply, replay.body).map((p) => `replayed reply: ${p}`),
      );
    });
    await check(async () => {
      const next = await call(newerApi, "POST", `/conversations/${IDS.conversationA}/messages`, {
        id: IDS.messageA2,
        body: CHECK_MESSAGE,
      });
      expectStatus("a new message in A", next, 200);
      if (next.body?.outcome !== SERVED) {
        problems.push(`a new message in A got "${next.body?.outcome}", not ${SERVED}`);
      }
    });
    await check(async () => {
      const startC = await call(newerApi, "POST", "/conversations", {
        id: IDS.conversationC,
        customer_id: CHECK_CUSTOMER_ID,
        channel: "web",
      });
      expectStatus("start conversation C (the customer the partner is granted)", startC, 201);
      const replyC = await call(newerApi, "POST", `/conversations/${IDS.conversationC}/messages`, {
        id: IDS.messageC1,
        body: CHECK_MESSAGE,
      });
      expectStatus("message in C", replyC, 200);
      if (replyC.body?.outcome !== SERVED) {
        problems.push(`a message in C got "${replyC.body?.outcome}", not ${SERVED}`);
      }
    });
    await check(async () => {
      const readAgain = await call(newerApi, "GET", `/conversations/${IDS.conversationA}`);
      expectStatus("read A after the new message", readAgain, 200);
      const turns = readAgain.body?.turns?.length ?? 0;
      const expectedTurns = (written.a.turns?.length ?? 0) + 1;
      if (turns !== expectedTurns) {
        problems.push(
          `conversation A has ${turns} turn(s) after one new message; expected ${expectedTurns}`,
        );
      }
    });
  });

  await timed(`This version: platform-key list-customers --partner=${plan.partnerId}`, () =>
    check(async () => {
      const listed = await platformKey(WORKSPACE, [
        "list-customers",
        `--partner=${plan.partnerId}`,
      ]);
      console.log(listed.stdout.trim());
      problems.push(
        ...grantProblems(plan, {
          before: grantBefore,
          after: listsCustomer(listed.stdout, CHECK_CUSTOMER_ID),
        }),
      );
    }),
  );

  // Last, so every store has made its tables (some do so on first use).
  const schema = compareSchemas(schemaBefore, await schemaSnapshot(database.url));
  problems.push(...schema.problems);
  const rowsAtEnd = await rowSnapshot(database.url, rowsBefore.keyColumns);
  problems.push(...preservationProblems(rowsBefore, rowsAfterStart, rowsAtEnd));
  const rows = compareRowCounts(rowsBefore.counts, rowsAtEnd.counts);
  console.log(`Rows: ${rows.summary}`);
  console.log(
    `Schema: ${schemaBefore.length} columns before; added ${schema.addedTables.length} table(s)` +
      (schema.addedTables.length > 0 ? ` (${schema.addedTables.join(", ")})` : "") +
      ` and ${schema.addedColumns.length} column(s) to existing tables` +
      (schema.addedColumns.length > 0 ? ` (${schema.addedColumns.join(", ")})` : ""),
  );

  if (problems.length > 0) {
    throw new Error(
      `the upgrade lost or changed data:\n${problems.map((p) => `- ${p}`).join("\n")}\n` +
        `The API's last output:\n${newerApi.stderrTail()}`,
    );
  }

  const summary = renderSummary({
    steps,
    commit:
      `${older.commit} upgraded to ${workspace.commit}` +
      (workspace.workingTreeClean ? "" : " plus uncommitted changes"),
    conditions:
      `Node.js ${process.versions.node}, ${os.availableParallelism()} CPUs, ` +
      `${database.description}; model keys empty (offline turns only)`,
  })
    .replace("### Clean-install check", "### Upgrade check")
    .replace(", checked out fresh;", " (this workspace as it is on disk);");
  console.log(`\n${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The result is printed only after everything has been stopped and removed.
  const finish = async (checkPassed) => {
    const { message, exitCode } = finalReport({
      checkPassed,
      teardownFailures: await cleanups.run(),
    });
    if (message) {
      (exitCode === 0 ? console.log : console.error)(
        `\n${message.replace("Clean-install check", "Upgrade check")}`,
      );
    }
    process.exitCode = exitCode;
  };
  main()
    .then(() => finish(true))
    .catch(async (error) => {
      console.error(`\nUpgrade check failed: ${error instanceof Error ? error.message : error}`);
      await finish(false);
    });
}
