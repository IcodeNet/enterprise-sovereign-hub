import assert from "node:assert/strict";
import test from "node:test";
import { evidenceLabel } from "./evidence-label";

const evidence = {
  tool: "getAccountDetails",
  source: "Account records",
  asOf: "2026-11-04T13:47:20.045Z",
  version: "mock-data-2026-11-04.2",
  notes: ["Balances as held today; a joint account shows its whole balance."],
};

test("the source line names the tool's data source and when it was read, in UK time", () => {
  assert.equal(evidenceLabel(evidence), "Source: Account records · as of 4 Nov 2026, 13:47");
  // British Summer Time is applied: 11:00 UTC on 1 July is 12:00 in London.
  assert.equal(
    evidenceLabel({ ...evidence, asOf: "2026-07-01T11:00:00Z" }),
    "Source: Account records · as of 1 Jul 2026, 12:00",
  );
});

test("an unreadable time still names the source, and never shows the data version", () => {
  assert.equal(evidenceLabel({ ...evidence, asOf: "not a date" }), "Source: Account records");
  assert.doesNotMatch(evidenceLabel(evidence), /mock-data/);
});

test("another installation's source line is in its own time zone and language (fix 8)", () => {
  const athens = { language: "en-GB", currency: "EUR", timeZone: "Europe/Athens" };
  assert.equal(
    evidenceLabel(evidence, athens),
    "Source: Account records · as of 4 Nov 2026, 15:47",
  );
  assert.equal(
    evidenceLabel(evidence, { ...athens, language: "de-DE" }),
    "Source: Account records · as of 4. Nov. 2026, 15:47",
  );
});
