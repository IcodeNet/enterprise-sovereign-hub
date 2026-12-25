/**
 * Every place the API keeps data, and the test that proves one owner cannot
 * reach another's share of it (E03, multi-tenancy and data isolation, issue #4).
 *
 * The inventory is docs/industrialisation/24-e03-tenant-isolation-inventory.md:
 * section 1.2 lists the PostgreSQL tables, section 1.3 the files kept without a
 * database, and section 3 the gaps, each with an id such as G13. This test is
 * item 2 of its section 4 (the first half of gap G13): "a new table or store can
 * be added with no cross-owner test".
 *
 * An "owner" is whoever a record belongs to: today a customer (customer id), a
 * partner (a business whose server calls the partner API with a platform key),
 * or both. "Isolation" means one owner can neither read nor change another's
 * records. There is no tenant (a company's own share of a shared installation)
 * yet, so the tests named here prove customer against customer and partner
 * against partner, as doc 24 section 1.6 says.
 *
 * It needs no database. It reads the API's own source, every non-test file
 * under apps/api (TypeScript, JavaScript and SQL; `node_modules` and build
 * output left out):
 * - Tables: every store creates its tables at start-up with a
 *   `create table [if not exists] <name> (` statement in its own source file
 *   (run through shared/postgres-migrate.ts). This test finds every such
 *   statement, including `create temporary table`, `create unlogged table`,
 *   `create table <name> as select ...` (a table made from a query) and a name
 *   with a schema in front (a schema is a named group of tables), such as
 *   `public.x`, which is then listed with its schema. A `create table` whose name
 *   is built from a variable (`${...}` in a template string, anywhere in the
 *   name, as in `tenant_${name}`) cannot be read, so the test fails on it rather
 *   than miss it. The first self-check below proves both on sample text.
 * - Files: the default file paths `"./data/<name>"` and `"data/<name>"`
 *   declared in any source file (server.ts, spend/spend-config.ts,
 *   policy-audit/default-paths.ts and so on), used when EUNOMIA_DATABASE_URL is
 *   not set. A path built in pieces (for example `join("data", name)`) is not
 *   found; none exists today.
 *
 * It fails when a table or file appears that is not listed below, when a listed
 * one no longer exists, when a named test is not declared in its test file (as
 * `test("<title>"` or `it("<title>"`), and when a gap id is not in doc 24's gap
 * table. A new store therefore has to come with a line here: either the test
 * that proves its isolation, or the gap it falls under, said openly.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../", import.meta.url));
/** The API package (apps/api), whose source is scanned. */
const API = fileURLToPath(new URL("../../", import.meta.url));
const DOC_24 = fileURLToPath(
  new URL(
    "../../../../docs/industrialisation/24-e03-tenant-isolation-inventory.md",
    import.meta.url,
  ),
);

/** A test that proves isolation: its file (under src/) and its exact title. */
interface IsolationTest {
  file: string;
  title: string;
}

/**
 * How a store stands:
 * - `tested`: the tests named prove one owner cannot reach another's records.
 * - `gap`: no isolation test yet; `gap` is the id of the doc 24 gap (section 3)
 *   that covers it, and `why` says in plain words what is missing.
 * - `shared`: not anyone's data (an operational switch shared by the whole
 *   installation on purpose), so there is nothing to isolate; `why` says so.
 * - `not served`: owned data that no API route reads, so no caller can reach
 *   another owner's share through the API; no isolation test proves anything
 *   about it. `why` says who does read it. Once a route reads it, it needs a
 *   test or a gap.
 */
type Coverage =
  | { owner: string; status: "tested"; tests: IsolationTest[] }
  | { owner: string; status: "gap"; gap: string; why: string }
  | { owner: string; status: "shared"; why: string }
  | { owner: string; status: "not served"; why: string };

// The tests the entries below point to, each by its file and exact title.
const CUSTOMER_FILES: IsolationTest = {
  file: "shared/tenant-isolation.test.ts",
  title: "file and memory mode: one customer cannot see or act on another's records",
};
const CUSTOMER_DB: IsolationTest = {
  file: "shared/tenant-isolation.test.ts",
  title: "database mode: one customer cannot see or act on another's records",
};
const PARTNER_CONVERSATION_TAKEOVER: IsolationTest = {
  file: "shared/tenant-isolation-streams-partner.test.ts",
  title:
    "a partner conversation belongs to its customer: another customer cannot take it over, use it or read its trace",
};
const PARTNER_CONVERSATION_DB: IsolationTest = {
  file: "shared/tenant-isolation-partner-keys.test.ts",
  title: "database mode: one partner's key cannot reach another partner's conversation",
};
const PARTNER_GRANTS_DB: IsolationTest = {
  file: "shared/tenant-isolation-partner-keys.test.ts",
  title: "database mode: customer grants deny by default and are per partner",
};
const PARTNER_WRITES_DB: IsolationTest = {
  file: "shared/tenant-isolation-partner-keys.test.ts",
  title: "database mode: a customer granted to two partners: neither reaches the other's writes",
};
const PARTNER_KEY_ROTATION: IsolationTest = {
  file: "shared/tenant-isolation-partner-keys.test.ts",
  title: "rotating a key keeps its partner and its access, and never reaches legacy data",
};

/** Every PostgreSQL table the API creates, by name (doc 24, section 1.2). */
const TABLES: Record<string, Coverage> = {
  traces: {
    owner: "customer_id",
    status: "tested",
    tests: [CUSTOMER_DB, PARTNER_CONVERSATION_TAKEOVER],
  },
  // Each check's pass or fail for a trace: written with its trace, never read.
  trace_checks: {
    owner: "customer_id (through its trace)",
    status: "not served",
    why: "no API route reads it; it is written with each trace and read only by operators' own database queries",
  },
  conversations: { owner: "customer_id", status: "tested", tests: [CUSTOMER_DB] },
  conversation_turns: {
    owner: "customer_id (through its conversation)",
    status: "tested",
    tests: [CUSTOMER_DB],
  },
  public_conversations: {
    owner: "partner_id and customer_id",
    status: "tested",
    tests: [PARTNER_CONVERSATION_DB, PARTNER_CONVERSATION_TAKEOVER],
  },
  public_message_receipts: {
    owner: "partner_id and customer_id (through its conversation)",
    status: "gap",
    gap: "G13",
    why: "no test tries to reach another partner's receipt (the record that stops a retried message running twice)",
  },
  partner_customers: {
    owner: "partner_id and customer_id",
    status: "tested",
    tests: [PARTNER_GRANTS_DB],
  },
  platform_keys: {
    owner: "partner_id",
    status: "tested",
    tests: [PARTNER_CONVERSATION_DB, PARTNER_KEY_ROTATION],
  },
  platform_writes: {
    owner: "customer_id and partner_id",
    status: "tested",
    tests: [CUSTOMER_DB, PARTNER_WRITES_DB],
  },
  approvals: { owner: "customer_id", status: "tested", tests: [CUSTOMER_DB] },
  challenges: { owner: "customer_id", status: "tested", tests: [CUSTOMER_DB] },
  customer_goals: { owner: "customer_id", status: "tested", tests: [CUSTOMER_DB] },
  feedback: { owner: "customer_id", status: "tested", tests: [CUSTOMER_DB] },
  handoffs: {
    owner: "customer_id",
    status: "gap",
    gap: "G13",
    why: "no test that one customer cannot see another's call-back requests",
  },
  policy_audit: {
    owner: "customer_id",
    status: "gap",
    gap: "G10",
    why: "one chain for the whole installation; an owner-review area, not designed yet",
  },
  review_outbox: {
    owner: "none (trace id only)",
    status: "gap",
    gap: "G11",
    why: "entries have no owner of their own and are sent for every customer",
  },
  idempotent_replies: {
    owner: "customer_id",
    status: "gap",
    gap: "G13",
    why: "no test that one customer's retry key cannot fetch another's stored reply",
  },
  rate_limit_windows: {
    owner: "subject_id (customer or platform key)",
    status: "gap",
    gap: "G12",
    why: "limits are per customer id across every partner; no per-owner test",
  },
  rate_limit_hits: {
    owner: "subject_id (customer or platform key)",
    status: "gap",
    gap: "G12",
    why: "as rate_limit_windows",
  },
  spend_turns: {
    owner: "principal_id (a hash of the sign-in token id)",
    status: "gap",
    gap: "G12",
    why: "no test that one person's paid-model turns do not count against another's",
  },
  spend_months: {
    owner: "none (one total for the installation)",
    status: "gap",
    gap: "G12",
    why: "one monthly spending ceiling shared by everyone",
  },
  dependency_breakers: {
    owner: "none",
    status: "shared",
    why: "which outside service is switched off for a while; operational, not customer data, shared on purpose",
  },
  installation_record: {
    owner: "none (one row: the installation the database belongs to)",
    status: "shared",
    why: "which installation this database belongs to (doc 24, G8); written once at start-up and read only to refuse another installation's server, not customer data",
  },
  inbound_replay_keys: {
    owner: "key text includes channel and customer id",
    status: "gap",
    gap: "G13",
    why: "no test that one customer's accepted message id does not block another's",
  },
};

/**
 * Every file the API keeps without a database, by its default name under
 * data/, wherever it is declared (doc 24, section 1.3). The file-mode test
 * gives the server its own temporary approvals, challenges, traces, policy
 * audit, conversations and writes files (writes/test-savings-platform.ts); the
 * others fall back to their defaults there and are not checked across owners.
 */
const FILES: Record<string, Coverage> = {
  "approvals.json": { owner: "customer_id", status: "tested", tests: [CUSTOMER_FILES] },
  "challenges.json": { owner: "customer_id", status: "tested", tests: [CUSTOMER_FILES] },
  "traces.json": { owner: "customer_id", status: "tested", tests: [CUSTOMER_FILES] },
  "conversations.json": { owner: "customer_id", status: "tested", tests: [CUSTOMER_FILES] },
  "writes.json": {
    owner: "customer_id (partner_id is proven in database mode only)",
    status: "tested",
    tests: [CUSTOMER_FILES],
  },
  "feedback.json": {
    owner: "customer_id",
    status: "gap",
    gap: "G13",
    why: "the file-mode test does not give the server its own feedback file, so this file is not checked across customers",
  },
  "handoffs.json": {
    owner: "customer_id",
    status: "gap",
    gap: "G13",
    why: "as the handoffs table",
  },
  "review-outbox.json": {
    owner: "none (trace id only)",
    status: "gap",
    gap: "G11",
    why: "as the review_outbox table",
  },
  "policy-audit.jsonl": {
    owner: "customer_id",
    status: "gap",
    gap: "G10",
    why: "as the policy_audit table",
  },
  // Declared in policy-audit/default-paths.ts and policy-audit/database-audit.ts.
  // An anchor holds only the head of the one audit chain (how many entries and
  // the newest hash), kept beside the log so a rewritten or shortened log can be
  // spotted. No customer data, but it belongs to the chain and splits with it.
  "policy-audit.anchor.jsonl": {
    owner: "none (the head of the installation's one audit chain)",
    status: "gap",
    gap: "G10",
    why: "checks the one chain for the whole installation; it would split with the chain if each tenant had its own",
  },
  "policy-audit-db.anchor.jsonl": {
    owner: "none (the head of the installation's one audit chain, database mode)",
    status: "gap",
    gap: "G10",
    why: "as policy-audit.anchor.jsonl, for the chain kept in the policy_audit table",
  },
  // Declared in spend/spend-config.ts: the spend ledger without a database.
  "spend-ledger.json": {
    owner: "principal_id (a hash of the sign-in token id) for turns; none for the month",
    status: "gap",
    gap: "G12",
    why: "as spend_turns and spend_months: no test that one person's paid-model turns do not count against another's, and one monthly ceiling for everyone",
  },
  "maintenance.json": {
    owner: "none",
    status: "shared",
    why: "the operator's maintenance switch (pauses the service); not customer data",
  },
};

/** Folders under apps/api that are not its own source. */
const NOT_SOURCE = new Set(["node_modules", "dist", "build", "coverage", "data", ".turbo"]);
/** Source file kinds that could create a table or name a data file. */
const SOURCE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs|sql)$/;
/** Test files, which may create scratch tables and files of their own. */
const TEST_FILE = /\.test\.[a-z]+$/;

/** Every non-test source file under apps/api, as paths relative to apps/api. */
function sourceFiles(dir = API): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!NOT_SOURCE.has(entry.name)) found.push(...sourceFiles(path));
    } else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
      found.push(relative(API, path));
    }
  }
  return found;
}

/** A table name, with or without double quotes, kept in lower case. */
const NAME = String.raw`"?[a-z_][a-z0-9_]*"?`;
/** The words that may come between `create` and `table`. */
const TABLE_KIND = String.raw`create\s+(?:(?:global|local)\s+)?(?:(?:temp|temporary|unlogged)\s+)?table\s+(?:if\s+not\s+exists\s+)?`;

/**
 * Table names in a `create table` statement: optional `temporary` or
 * `unlogged`, optional `if not exists`, then the name (with its schema, if one
 * is given) and either its opening bracket or `as` (a table made from a query,
 * `create table x as select ...`). Requiring one of the two keeps out comments
 * that only mention "create table if not exists".
 */
const CREATE_TABLE = new RegExp(
  String.raw`\b${TABLE_KIND}((?:${NAME}\.)?${NAME})(?:\s*\(|\s+as\b)`,
  "gi",
);
/**
 * A `create table` whose name is built from a variable, which cannot be read:
 * `${` anywhere in the name, with or without a schema, quotes or a written-out
 * part before it (`${name}`, `tenant_${name}`, `public."t_${name}"`,
 * `${schema}.t`).
 */
const CREATE_TABLE_FROM_VARIABLE = new RegExp(String.raw`\b${TABLE_KIND}[a-z0-9_."]*\$\{`, "gi");

/**
 * The tables one source text creates, and every `create table` in it whose name
 * comes from a variable. Kept apart from the file reading so the self-checks
 * below can run it on sample text.
 */
function scanTables(text: string): { names: string[]; unreadable: string[] } {
  return {
    names: [...text.matchAll(CREATE_TABLE)].map((m) => m[1].replaceAll('"', "").toLowerCase()),
    unreadable: [...text.matchAll(CREATE_TABLE_FROM_VARIABLE)].map((m) => m[0]),
  };
}

/** Every table created in the API's source, with the files that create it. */
function tablesInSource(): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  const unreadable: string[] = [];
  for (const file of sourceFiles()) {
    const found = scanTables(readFileSync(join(API, file), "utf8"));
    for (const name of found.names) {
      tables.set(name, [...(tables.get(name) ?? []), file]);
    }
    for (const statement of found.unreadable) {
      unreadable.push(`${file}: ${JSON.stringify(statement)}`);
    }
  }
  assert.ok(
    unreadable.length === 0,
    "a create table statement takes its name from a variable, so this test cannot " +
      `tell which table it is; write the name out in full: ${unreadable.join("; ")}`,
  );
  return tables;
}

/**
 * A default data file path, `"./data/<name>"` or `"data/<name>"`, in any kind
 * of quotes. The quote before it keeps out longer paths such as "x/data/y".
 */
const DATA_FILE = /["'`](?:\.\/)?data\/([^"'`\s]+)["'`]/g;

/** Default file names under data/, from every source file. */
function dataFilesInSource(): Set<string> {
  const files = new Set<string>();
  for (const file of sourceFiles()) {
    if (file.endsWith(".sql")) continue;
    for (const match of readFileSync(join(API, file), "utf8").matchAll(DATA_FILE)) {
      files.add(match[1]);
    }
  }
  return files;
}

/** Whether a test file declares a test with exactly this title. */
function declaresTest(text: string, title: string): boolean {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(
    String.raw`\b(?:test|it)(?:\.(?:only|skip|todo))?\(\s*(["'\x60])${escaped}\1`,
  ).test(text);
}

/** Gap ids in doc 24's gap table (section 3), e.g. "G13". */
function gapIdsInDoc24(): Set<string> {
  const doc = readFileSync(DOC_24, "utf8");
  return new Set([...doc.matchAll(/^\|\s*(G\d+)\s*\|/gm)].map((m) => m[1]));
}

/**
 * Names found in the source that the inventory does not list. `Object.hasOwn`
 * checks the inventory's own entries only: `name in listed` would also accept
 * names every object inherits, such as `constructor` or `toString`.
 */
function unlisted(inSource: Set<string>, listed: Record<string, Coverage>): string[] {
  return [...inSource].filter((name) => !Object.hasOwn(listed, name)).sort();
}

/** Compares what the source has with what is listed, naming every difference. */
function assertSameNames(
  kind: string,
  inSource: Set<string>,
  listed: Record<string, Coverage>,
): void {
  const missing = unlisted(inSource, listed);
  const gone = Object.keys(listed)
    .filter((name) => !inSource.has(name))
    .sort();
  const problems: string[] = [];
  if (missing.length > 0) {
    problems.push(
      `${kind} not listed in store-isolation.inventory.test.ts: ${missing.join(", ")}. ` +
        "Add each with the test that proves one owner cannot reach another's rows, " +
        "or the doc 24 gap it falls under.",
    );
  }
  if (gone.length > 0) {
    problems.push(
      `${kind} listed but no longer in the source: ${gone.join(", ")}. Remove them here and in doc 24.`,
    );
  }
  assert.deepEqual(problems, []);
}

test("the table scanner reads written-out names and refuses names built from a variable", () => {
  const sample = [
    "create table if not exists plain_rows (id int)",
    'CREATE UNLOGGED TABLE "Quoted" (id int)',
    "create temporary table public.with_schema(id int)",
    "create table copied_rows as select * from plain_rows",
    "-- a comment that only says create table if not exists",
    "CREATE TABLE ${name} (id int)",
    "CREATE TABLE tenant_${name} (id int)",
    'create table public."t_${name}" (id int)',
    "create table ${schema}.rows (id int)",
    "create table tenant_${name} as select 1",
  ].join("\n");
  const { names, unreadable } = scanTables(sample);
  assert.deepEqual(names, ["plain_rows", "quoted", "public.with_schema", "copied_rows"]);
  assert.deepEqual(unreadable, [
    "CREATE TABLE ${",
    "CREATE TABLE tenant_${",
    'create table public."t_${',
    "create table ${",
    "create table tenant_${",
  ]);
});

test("a name every object inherits, such as constructor, is not taken as listed", () => {
  const listed: Record<string, Coverage> = {
    listed_rows: { owner: "customer_id", status: "shared", why: "a sample entry" },
  };
  assert.deepEqual(
    unlisted(new Set(["listed_rows", "constructor", "toString", "new_rows"]), listed),
    ["constructor", "new_rows", "toString"],
  );
});

test("every PostgreSQL table the API creates is listed with its isolation test or gap", () => {
  const tables = tablesInSource();
  // Guards against the pattern silently matching nothing.
  assert.ok(
    tables.size >= 20,
    `only ${tables.size} tables found; has the pattern stopped matching?`,
  );
  assertSameNames("Tables", new Set(tables.keys()), TABLES);
});

test("every file the API keeps without a database is listed with its isolation test or gap", () => {
  const files = dataFilesInSource();
  assert.ok(
    files.size >= 5,
    `only ${files.size} data files found; has the pattern stopped matching?`,
  );
  assertSameNames("Data files", files, FILES);
});

test("every named isolation test exists, and every gap id is in doc 24", () => {
  const gaps = gapIdsInDoc24();
  assert.ok(gaps.has("G13"), "doc 24's gap table was not found");
  const problems: string[] = [];
  for (const [name, coverage] of [...Object.entries(TABLES), ...Object.entries(FILES)]) {
    if (coverage.status === "tested") {
      assert.ok(coverage.tests.length > 0, `${name}: tested, but no test named`);
      for (const { file, title } of coverage.tests) {
        const text = readFileSync(join(SRC, file), "utf8");
        // The title as the first argument of a test(...) or it(...) call.
        if (!declaresTest(text, title)) {
          problems.push(`${name}: no test titled ${JSON.stringify(title)} in ${file}`);
        }
      }
    } else if (coverage.status === "gap" && !gaps.has(coverage.gap)) {
      problems.push(`${name}: gap ${coverage.gap} is not in doc 24's gap table`);
    }
  }
  assert.deepEqual(problems, []);
});
