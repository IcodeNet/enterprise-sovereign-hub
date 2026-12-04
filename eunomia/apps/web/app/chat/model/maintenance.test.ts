import assert from "node:assert/strict";
import test from "node:test";
import { maintenanceMessage, maintenanceUntil } from "./maintenance";

const now = Date.parse("2026-11-04T13:00:00Z");

test("a 503 maintenance reply gives the time Eunomia is back; anything else gives none", () => {
  assert.equal(
    maintenanceUntil(503, { errorClass: "maintenance" }, "5400", now)?.toISOString(),
    "2026-11-04T14:30:00.000Z",
  );
  assert.equal(maintenanceUntil(503, { errorClass: "audit_unavailable" }, "60", now), null);
  assert.equal(maintenanceUntil(500, { errorClass: "maintenance" }, "60", now), null);
  // No usable Retry-After: a short wait, so the page asks again soon.
  assert.equal(
    maintenanceUntil(503, { errorClass: "maintenance" }, null, now)?.toISOString(),
    "2026-11-04T13:01:00.000Z",
  );
});

test("the banner gives the UK time, and the day when it is not today", () => {
  assert.equal(
    maintenanceMessage(new Date("2026-11-04T14:30:00Z"), "Eunomia", now),
    "Eunomia is down for planned maintenance until 14:30 (UK time). Your conversation is kept; please come back then.",
  );
  assert.match(
    maintenanceMessage(new Date("2026-11-05T09:00:00Z"), "Eunomia", now),
    /until Thursday 09:00/,
  );
});

test("another installation's banner gives its own time zone, by name, and its own day (fix 8)", () => {
  const ireland = { language: "en-IE", currency: "EUR", timeZone: "Europe/Dublin" };
  const athens = { language: "en-GB", currency: "EUR", timeZone: "Europe/Athens" };
  assert.match(
    maintenanceMessage(new Date("2026-11-04T14:30:00Z"), "Penny", now, athens),
    // The name comes from the runtime's time zone data, so its exact words may vary.
    /^Penny is down for planned maintenance until 16:30 \(Eastern European( Standard)? Time\)\./,
  );
  // 23:30 in London is already the next day in Athens, so the day is named there.
  const late = Date.parse("2026-11-04T21:30:00Z");
  assert.match(
    maintenanceMessage(new Date("2026-11-04T22:30:00Z"), "Penny", late, athens),
    /until Thursday 00:30/,
  );
  assert.match(
    maintenanceMessage(new Date("2026-11-04T14:30:00Z"), "Penny", now, ireland),
    /until 14:30 \((Ireland|Irish|Greenwich Mean) Time\)/,
  );
});
