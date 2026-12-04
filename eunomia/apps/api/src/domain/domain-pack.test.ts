import assert from "node:assert/strict";
import test from "node:test";
import {
  domainPack,
  installationBranding,
  installationSettings,
  intentInDomain,
} from "./domain-pack.js";

test("a council's pack sends anything outside it to the FAQ; savings keeps every intent", () => {
  const councils = domainPack("councils");
  assert.equal(intentInDomain("balance", councils), "faq");
  assert.equal(intentInDomain("unknown", councils), "faq");
  assert.equal(intentInDomain("faq", councils), null);
  assert.equal(intentInDomain("about", councils), null);
  const savings = domainPack("savings");
  assert.equal(intentInDomain("balance", savings), null);
  assert.equal(intentInDomain("unknown", savings), null);
});

test("an installation's domain and customer type come from its instance file", () => {
  assert.deepEqual(installationSettings({ EUNOMIA_INSTALLATION: "brookfield" }), {
    installation: "brookfield",
    domain: "councils",
    segment: "resident",
  });
  assert.equal(installationSettings({ EUNOMIA_INSTALLATION: "eunomia" }).domain, "savings");
});

test("branding: the domain's defaults, with the platform's own settings over them", () => {
  const council = installationBranding({ EUNOMIA_INSTALLATION: "brookfield" });
  // Set by the platform.
  assert.equal(council.platformName, "Brookfield District Council");
  // From the councils domain's defaults.
  assert.equal(council.role, "the residents' assistant");
  assert.deepEqual(council.starterQuestions[0], "When is my bin collected?");
  // Eunomia's savings wording is configuration too, and reads as before.
  const savings = installationBranding({ EUNOMIA_INSTALLATION: "eunomia" });
  assert.deepEqual(
    [savings.assistantName, savings.role, savings.eyebrow, savings.tagline],
    ["Eunomia", "the savings assistant", "Savings guide", "Your savings, sorted."],
  );
  assert.equal(domainPack("councils").features.goals, false);
  assert.equal(domainPack("savings").features.goals, true);
});
