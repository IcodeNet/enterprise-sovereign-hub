/**
 * The pure parts of scripts/upgrade-check.mjs: the command line, how it
 * compares what the older release returned with what this version returns,
 * how it compares the database's tables and columns before and after, and how
 * it reads `platform-key list-customers`. The check itself (an older checkout,
 * two APIs and a database) is not run here; run `pnpm upgrade:check`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  CHECK_CUSTOMER_ID,
  DEFAULT_FROM,
  LEGACY_PARTNER_ID,
  compareRowCounts,
  compareSchemas,
  expectStatus,
  listsCustomer,
  lostOrChanged,
  parseArgs,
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
