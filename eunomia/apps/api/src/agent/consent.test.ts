import assert from "node:assert/strict";
import test from "node:test";
import { consentRequest, portfolioConsent } from "./consent.js";

test("the consent statement names this installation's assistant, and its version follows the wording", () => {
  const eunomia = portfolioConsent({ name: "Eunomia" });
  const renamed = portfolioConsent({ name: "Penny" });
  assert.match(eunomia.statement, /^I agree that Eunomia may use my account balances/);
  assert.match(renamed.statement, /^I agree that Penny may use/);
  assert.doesNotMatch(renamed.statement, /Eunomia|\{assistantName\}/);
  // A new name is new wording: the old version no longer matches, so the card is shown again.
  assert.notEqual(renamed.version, eunomia.version);
  assert.match(eunomia.version, /^portfolio-spread\/v2\+[0-9a-f]{12}$/);
  assert.deepEqual(portfolioConsent({ name: "Eunomia" }), eunomia);
  assert.equal(consentRequest({ name: "Penny" }).statement, renamed.statement);
  assert.equal(consentRequest({ name: "Penny" }).version, renamed.version);
});
