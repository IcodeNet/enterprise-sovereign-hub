/**
 * The partner and key list's words (E09, issue #10; doc 23, section 3,
 * item 4): every status and scope carries its meaning, a missing time says
 * what its absence means, customer ids are quoted so hidden characters show,
 * and the empty states say why.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  customersSummary,
  emptyStateMessage,
  keyRows,
  keyScopeWords,
  keyStatusWords,
  partnerHeading,
  partnersErrorMessage,
  quoteCustomerId,
  type Partner,
  type PartnerKey,
} from "./partners-panel";

const KEY: PartnerKey = {
  keyId: "6f1c2a7e-0000-4000-8000-000000000001",
  name: "Tidewell live",
  scope: "runtime",
  status: "live",
  createdAt: "2026-12-01T09:00:00.000Z",
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: "2026-12-05T09:30:00.000Z",
};

test("each key row has a label and a value in words; absent times say what that means", () => {
  assert.deepEqual(
    keyRows(KEY).map((row) => [row.label, row.value]),
    [
      ["Status", "Live: the public API accepts it now"],
      [
        "Scope (which routes it may call)",
        "runtime (the conversation and confirmation routes a partner's system uses while running)",
      ],
      ["Created", "09:00 on 1 Dec 2026 (UTC)"],
      ["Expires", "never (no expiry set)"],
      ["Revoked", "not revoked"],
      ["Last used", "09:30 on 5 Dec 2026 (UTC)"],
      [
        "Key id (not a secret: what platform-key rotate and revoke take as --key)",
        "6f1c2a7e-0000-4000-8000-000000000001",
      ],
    ],
  );
  const unused = keyRows({ ...KEY, lastUsedAt: null }).find((row) => row.id === "last-used");
  assert.equal(unused?.value, "never used");
});

test("every status and scope is explained, and an unknown one says so", () => {
  assert.match(keyStatusWords("expired"), /^Expired: .*refuses it$/);
  assert.match(keyStatusWords("revoked"), /^Revoked: switched off by an operator/);
  assert.equal(keyScopeWords("config"), "config (setting-up routes (none exist yet))");
  assert.equal(keyScopeWords("other"), "other (not described here yet)");
});

test("customer ids are quoted with hidden characters escaped, as the platform-key command prints them", () => {
  assert.equal(quoteCustomerId("cust-1"), '"cust-1"');
  assert.equal(quoteCustomerId(" x "), '" x "');
  assert.equal(quoteCustomerId("a\u00a0b"), '"a\\u00a0b"');
  assert.equal(quoteCustomerId("\u202eevil"), '"\\u202eevil"');
});

test("the partner heading explains legacy, and the customers line counts what is listed", () => {
  const partner: Partner = {
    partnerId: "tidewell",
    legacy: false,
    keys: [KEY],
    customers: [{ customerId: "a", grantedAt: KEY.createdAt }],
    customerCount: 1,
  };
  assert.equal(partnerHeading(partner), "Partner tidewell");
  assert.match(
    partnerHeading({ ...partner, partnerId: "legacy", legacy: true }),
    /before partners existed/,
  );
  assert.equal(customersSummary(partner), "May act for 1 customer, listed by id.");
  assert.equal(
    customersSummary({ ...partner, customerCount: 105 }),
    "May act for 105 customers; the first 1 are listed, by id.",
  );
  assert.equal(
    customersSummary({ ...partner, customers: [], customerCount: 0 }),
    "No customers granted yet: it may act for no one.",
  );
});

test("the empty states say why the list is empty", () => {
  assert.match(
    emptyStateMessage({ publicApi: { on: false, reason: "no database" }, partners: [] }) ?? "",
    /no public API, because it has no database \(EUNOMIA_DATABASE_URL is not set\)/,
  );
  assert.match(
    emptyStateMessage({ publicApi: { on: true }, partners: [] }) ?? "",
    /^No partners yet: .*platform-key command\.$/,
  );
});

test("a refusal tells a customer the list is for reviewers", () => {
  assert.match(partnersErrorMessage(403), /^The partner and key list is for reviewers/);
  assert.match(partnersErrorMessage(404), /not served by this server/);
  assert.match(partnersErrorMessage(503), /Try again shortly/);
  assert.equal(partnersErrorMessage(500), "The partner list could not be read (HTTP 500).");
});
