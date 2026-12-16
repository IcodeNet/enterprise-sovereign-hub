/**
 * The Settings panel's words (E09, issue #10; doc 23, section 3, item 3):
 * every value has a label and a one-line explanation, every id carries its
 * meaning, and a time is given with its zone.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  closingTime,
  outcomeLabel,
  settingsErrorMessage,
  settingsRows,
  type SettingsView,
} from "./settings-panel";

const SAMPLE_SETTINGS: SettingsView = {
  database: { configured: true },
  strictAudit: {
    outcomes: ["policy_denied"],
    allowed: ["input_blocked", "policy_misconfiguration", "policy_denied"],
  },
  rateLimits: { customerTurnsPerMinute: 30, platformKeyCallsPerMinute: 600 },
  spendGuard: { on: true, monthlyCeilingGbp: 3 },
  sharedState: {
    rateLimits: "postgres",
    breakers: "postgres",
    idempotentReplies: "memory",
    inboundReplayGuard: "postgres",
  },
  quotaBreakers: {
    listed: true,
    open: [{ name: "compose:gpt-4o-mini", closesAt: "2026-12-16T14:05:00.000Z" }],
  },
  allowedOrigins: { count: 2 },
  build: { release: "dev" },
};

test("every row has a label, a value and a one-line explanation", () => {
  const rows = settingsRows(SAMPLE_SETTINGS);
  assert.deepEqual(
    rows.map((row) => row.id),
    [
      "database",
      "strict-audit",
      "customer-rate-limit",
      "key-rate-limit",
      "spend-guard",
      "shared-state",
      "quota-breakers",
      "allowed-origins",
      "build",
    ],
  );
  for (const row of rows) {
    assert.ok(row.label.length > 0, row.id);
    assert.ok(row.value.length > 0, row.id);
    assert.ok(row.explanation.length > 0 && !row.explanation.includes("\n"), row.id);
  }
});

test("values read in words: yes or no, ids with their meaning, times with their zone", () => {
  const byId = Object.fromEntries(settingsRows(SAMPLE_SETTINGS).map((row) => [row.id, row.value]));
  assert.equal(byId.database, "Yes");
  assert.equal(byId["strict-audit"], "policy_denied (the rules refused the request)");
  assert.equal(byId["spend-guard"], "On, monthly ceiling £3");
  assert.match(byId["shared-state"]!, /^rate limits: PostgreSQL \(shared by every API copy\);/);
  assert.match(
    byId["shared-state"]!,
    /replies kept for a retried request: memory \(this copy only\)/,
  );
  assert.equal(
    byId["quota-breakers"],
    "the model gpt-4o-mini, closes at 14:05 on 16 Dec 2026 (UTC)",
  );
  assert.equal(byId["allowed-origins"], "2");
});

test("the empty and unlisted cases say what they mean", () => {
  const rows = settingsRows({
    ...SAMPLE_SETTINGS,
    database: { configured: false },
    strictAudit: { ...SAMPLE_SETTINGS.strictAudit, outcomes: [] },
    quotaBreakers: { listed: false, reason: "breakers kept in memory" },
  });
  const byId = Object.fromEntries(rows.map((row) => [row.id, row.value]));
  assert.equal(byId.database, "No");
  assert.equal(byId["strict-audit"], "None (the default)");
  assert.equal(byId["quota-breakers"], "Not listed: breakers are kept in this copy's memory");
  assert.equal(
    settingsRows({ ...SAMPLE_SETTINGS, quotaBreakers: { listed: true, open: [] } })[6]!.value,
    "None open",
  );
  assert.equal(outcomeLabel("brand_new"), "brand_new (not described here yet)");
  assert.equal(closingTime("not a time"), "not a time");
});

test("a refusal says the panel is for reviewers; off says developer tools are off", () => {
  assert.match(settingsErrorMessage(403), /^The Settings panel is for reviewers/);
  assert.match(settingsErrorMessage(404), /developer tools are off/);
  assert.equal(settingsErrorMessage(500), "The settings could not be read (HTTP 500).");
});
