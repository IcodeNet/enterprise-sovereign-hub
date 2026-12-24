/**
 * The pure parts of scripts/upgrade-check.mjs: the command line, how it
 * compares what the older release returned with what this version returns,
 * how it compares the database's tables, columns and rows before and after,
 * how it sets up an older release with or without partners and grants, and how
 * it reads `platform-key list-customers`. The check itself (an older checkout,
 * two APIs and a database) is not run here; run `pnpm upgrade:check`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECK_CUSTOMER_ID,
  CHECK_KEY_NAME,
  CHECK_PARTNER_ID,
  DEFAULT_FROM,
  LEGACY_PARTNER_ID,
  compareRowCounts,
  compareSchemas,
  expectStatus,
  grantProblems,
  listsCustomer,
  lostOrChanged,
  missingRows,
  parseArgs,
  preservationProblems,
  ROWS_THAT_EXPIRE,
  sourceCapabilities,
  sourcePlan,
} from "./upgrade-check.mjs";

test("with no options it upgrades from the E00 baseline commit, named in full", () => {
  assert.deepEqual(parseArgs([]), { from: DEFAULT_FROM, pgBinDir: null, help: false });
  assert.match(DEFAULT_FROM, /^[0-9a-f]{40}$/);
  assert.equal(LEGACY_PARTNER_ID, "legacy");
  assert.equal(CHECK_CUSTOMER_ID, "customer-001");
});

test("options are read; unknown options and missing values are refused", () => {
  assert.deepEqual(parseArgs(["--from", "v0.1.0", "--pg-bin", "/usr/lib/postgresql/16/bin"]), {
    from: "v0.1.0",
    pgBinDir: "/usr/lib/postgresql/16/bin",
    help: false,
  });
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["-h"]).help, true);
  assert.throws(() => parseArgs(["--ref", "main"]), /unknown option --ref/);
  assert.throws(() => parseArgs(["--from"]), /--from needs a value/);
  assert.throws(() => parseArgs(["--from", "--help"]), /--from needs a value/);
  assert.throws(() => parseArgs(["--pg-bin", " "]), /--pg-bin needs a value/);
});

test("an answer with every old field unchanged passes, and added fields are allowed", () => {
  const before = { id: "a", status: "open", turns: [{ number: 1, reply: "hi" }] };
  const after = {
    id: "a",
    status: "open",
    partner: "legacy",
    turns: [{ number: 1, reply: "hi", outcome: "reply_served" }],
  };
  assert.deepEqual(lostOrChanged(before, after), []);
  assert.deepEqual(lostOrChanged(null, null), []);
});

test("a missing field, a changed value and a changed list are each named by their path", () => {
  const before = { id: "a", status: "finished", metadata: { ref: "x" }, turns: [{ reply: "hi" }] };
  assert.deepEqual(
    lostOrChanged(before, { id: "a", status: "open", turns: [{ reply: "hello" }] }),
    [
      'status was "finished" and is now "open"',
      "metadata is missing",
      'turns[0].reply was "hi" and is now "hello"',
    ],
  );
  assert.deepEqual(lostOrChanged(before, { ...before, turns: [] }), [
    "turns had 1 entries and now has 0",
  ]);
  assert.deepEqual(lostOrChanged(before, { ...before, turns: "none" }), [
    "turns is no longer a list",
  ]);
  assert.deepEqual(lostOrChanged(before, { ...before, metadata: null }), [
    "metadata is no longer an object",
  ]);
  assert.deepEqual(lostOrChanged({ n: 1 }, { n: "1" }), ['n was 1 and is now "1"']);
  assert.deepEqual(lostOrChanged("a", "b"), ['the answer was "a" and is now "b"']);
});

const row = (table, column, type = "text") => ({ table, column, type });

test("added tables and columns pass and are listed", () => {
  const before = [row("keys", "id"), row("keys", "name")];
  const after = [
    row("keys", "id"),
    row("keys", "name"),
    row("keys", "partner_id"),
    row("grants", "partner_id"),
  ];
  assert.deepEqual(compareSchemas(before, after), {
    problems: [],
    addedTables: ["grants"],
    addedColumns: ["keys.partner_id"],
  });
});

test("a dropped table, a dropped column and a changed type are problems", () => {
  const before = [
    row("keys", "id"),
    row("keys", "name"),
    row("keys", "created", "timestamp with time zone"),
    row("receipts", "id"),
  ];
  const after = [row("keys", "id"), row("keys", "created", "text")];
  assert.deepEqual(compareSchemas(before, after).problems, [
    "table receipts was dropped",
    "column keys.created changed type from timestamp with time zone to text",
    "column keys.name was dropped",
  ]);
});

test("row counts may grow; a table with fewer rows, or gone with rows, is a problem", () => {
  assert.deepEqual(compareRowCounts({ a: 1, b: 2, empty: 0 }, { a: 3, b: 2, c: 5 }), {
    problems: [],
    summary: "3 in 3 table(s) before, none fewer after; grew: a 1->3",
  });
  assert.deepEqual(compareRowCounts({ a: 2, b: 1 }, { a: 1 }).problems, [
    "table a had 2 row(s) and now has 1",
    "table b had 1 row(s) and is gone",
  ]);
});

test("list-customers output is read by the quoted id at the start of a line", () => {
  const output = [
    '"customer-001"  granted 2026-12-13T10:00:00.000Z',
    '"customer-0010"  granted 2026-12-13T10:00:00.000Z  also granted to: partner-b',
    "2 customer(s) for partner legacy.",
  ].join("\n");
  assert.equal(listsCustomer(output, "customer-001"), true);
  assert.equal(listsCustomer(output, "customer-0010"), true);
  assert.equal(listsCustomer(output, "customer-00"), false);
  assert.equal(listsCustomer("0 customer(s) for partner legacy.", "customer-001"), false);
});

test("an unexpected status names the call, the status and the body", () => {
  assert.doesNotThrow(() => expectStatus("read A", { status: 200, body: {} }, 200));
  assert.throws(
    () => expectStatus("read A", { status: 404, body: { code: "not_found" } }, 200),
    /read A: expected HTTP 200, got 404: \{"code":"not_found"\}/,
  );
});

// Finding 1 of the review of pull request 218: new rows written after the
// upgrade must not hide old rows the upgrade lost.
const snapshot = (traces, keys) => ({ counts: { traces }, keys: { traces: keys } });

test("an old row lost by the upgrade fails even when the check's own new rows outnumber it", () => {
  const before = snapshot(1, ['["trace-old"]']);
  const afterStart = snapshot(0, []);
  // At the end the two new messages have added two traces: the count grew, 1 -> 2.
  const atEnd = snapshot(2, ['["trace-new-1"]', '["trace-new-2"]']);
  assert.deepEqual(compareRowCounts(before.counts, atEnd.counts).problems, []);
  const problems = preservationProblems(before, afterStart, atEnd);
  assert.ok(
    problems.includes("straight after the upgrade: table traces had 1 row(s) and now has 0"),
    problems.join("\n"),
  );
  assert.ok(
    problems.some((p) => p.startsWith("at the end of the check: table traces lost 1 row(s)")),
    problems.join("\n"),
  );
});

test("a replaced row is found by its primary key even when the count is unchanged", () => {
  const before = snapshot(1, ['["trace-old"]']);
  const swapped = snapshot(1, ['["trace-other"]']);
  assert.deepEqual(missingRows(before, swapped), [
    'table traces lost 1 row(s) the older release wrote (primary key ["trace-old"])',
  ]);
  assert.equal(preservationProblems(before, swapped, swapped).length, 2);
});

test("rate-limit rows, which expire by design, are not looked for by key", () => {
  assert.ok(ROWS_THAT_EXPIRE.has("rate_limit_hits"));
  const before = { counts: { rate_limit_hits: 1 }, keys: { rate_limit_hits: ['["a"]'] } };
  const after = { counts: { rate_limit_hits: 2 }, keys: { rate_limit_hits: ['["b"]', '["c"]'] } };
  assert.deepEqual(missingRows(before, after), []);
});

test("rows kept and rows added pass; a table without a primary key relies on its count", () => {
  const before = { counts: { traces: 1, notes: 2 }, keys: { traces: ['["t1"]'] } };
  const afterStart = { counts: { traces: 1, notes: 2 }, keys: { traces: ['["t1"]'] } };
  const atEnd = {
    counts: { traces: 3, notes: 2 },
    keys: { traces: ['["t1"]', '["t2"]', '["t3"]'] },
  };
  assert.deepEqual(preservationProblems(before, afterStart, atEnd), []);
  const fewer = { counts: { traces: 1, notes: 1 }, keys: { traces: ['["t1"]'] } };
  assert.deepEqual(preservationProblems(before, fewer, atEnd), [
    "straight after the upgrade: table notes had 2 row(s) and now has 1",
  ]);
});

// Finding 2: the older release's key tool decides how the check sets it up.
const E00_TOOL = [
  "/**",
  " * pnpm --filter @eunomia/api platform-key create --name=<who> [--scope=runtime|config] [--days=<n>]",
  " */",
].join("\n");
const PARTNERS_TOOL = [
  "/**",
  " * pnpm --filter @eunomia/api platform-key create --name=<who> --partner=<partner id> [--join-legacy]",
  " * pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>",
  " */",
].join("\n");
const GRANTS_TOOL = [
  PARTNERS_TOOL,
  " * pnpm --filter @eunomia/api platform-key grant-customer --partner=<partner id> --customer=<customer id>",
].join("\n");

test("the older key tool's abilities are read from its source", () => {
  assert.deepEqual(sourceCapabilities(E00_TOOL), { partnerAware: false, grants: false });
  assert.deepEqual(sourceCapabilities(PARTNERS_TOOL), { partnerAware: true, grants: false });
  assert.deepEqual(sourceCapabilities(GRANTS_TOOL), { partnerAware: true, grants: true });
});

test("a release from before partners makes a key with a name only, for legacy", () => {
  const plan = sourcePlan(sourceCapabilities(E00_TOOL));
  assert.deepEqual(plan, {
    partnerId: LEGACY_PARTNER_ID,
    createArgs: ["create", `--name=${CHECK_KEY_NAME}`],
    grantArgs: null,
    grant: "made",
  });
});

test("a partner-aware release gets --partner, and a grant first when it has grants", () => {
  const partners = sourcePlan(sourceCapabilities(PARTNERS_TOOL));
  assert.deepEqual(partners.createArgs, [
    "create",
    `--name=${CHECK_KEY_NAME}`,
    `--partner=${CHECK_PARTNER_ID}`,
  ]);
  assert.equal(partners.grantArgs, null);
  assert.equal(partners.grant, "made");
  const grants = sourcePlan(sourceCapabilities(GRANTS_TOOL));
  assert.equal(grants.partnerId, CHECK_PARTNER_ID);
  assert.deepEqual(grants.grantArgs, [
    "grant-customer",
    `--partner=${CHECK_PARTNER_ID}`,
    `--customer=${CHECK_CUSTOMER_ID}`,
  ]);
  assert.equal(grants.grant, "kept");
});

test("a grant the upgrade should make must be new; a grant it should keep must have existed", () => {
  const made = sourcePlan({ partnerAware: false, grants: false });
  assert.deepEqual(grantProblems(made, { before: null, after: true }), []);
  assert.match(
    grantProblems(made, { before: null, after: false })[0],
    /did not grant partner legacy/,
  );
  assert.match(
    grantProblems(made, { before: true, after: true })[0],
    /already had the partner_customers table/,
  );
  const kept = sourcePlan({ partnerAware: true, grants: true });
  assert.deepEqual(grantProblems(kept, { before: true, after: true }), []);
  assert.match(grantProblems(kept, { before: true, after: false })[0], /lost the grant/);
  assert.match(grantProblems(kept, { before: null, after: true })[0], /did not record the grant/);
  assert.match(
    grantProblems(kept, { before: false, after: true })[0],
    new RegExp(CHECK_PARTNER_ID),
  );
});
