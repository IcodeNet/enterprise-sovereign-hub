import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installationProfiles, type ProfileSpec } from "./profiles.js";

const brookfield = { EUNOMIA_INSTALLATION: "brookfield" };

test("a council's picker lines show the address and which council it falls under", () => {
  const profiles = installationProfiles(brookfield);
  assert.equal(profiles.passed, true, profiles.errors.join("; "));
  assert.equal(profiles.file, "clients/brookfield/residents.json");
  assert.equal(profiles.label, "Resident profile");
  const line = (name: string) => profiles.people.find((person) => person.name === name)?.line;
  assert.equal(line("Alex Morgan"), "14 Mill Lane, BK1 2AB · Brookfield area · Band C");
  assert.equal(line("Sam Patel"), "3 Quay Road, HV4 9XY · not Brookfield (Harborview area)");
  assert.ok(profiles.people.every((person) => person.welcome === null));
});

test("no savings field reaches a council's profile, and no address a savings one", () => {
  const council = JSON.stringify(installationProfiles(brookfield).people);
  assert.doesNotMatch(council, /£|savings|ISA/);
  const savings = installationProfiles({ EUNOMIA_INSTALLATION: "eunomia" });
  assert.equal(savings.file, "domains/savings/customers.json");
  assert.doesNotMatch(JSON.stringify(savings.people), /postcode|Mill Lane/);
});

test("the savings profiles keep their picker line, detail and welcome", () => {
  const savings = installationProfiles({ EUNOMIA_INSTALLATION: "eunomia" });
  assert.equal(savings.passed, true, savings.errors.join("; "));
  const jamie = savings.people.find((person) => person.customerId === "customer-002");
  assert.equal(jamie?.line, "1 savings account, £4,000 · Single account, No ISA");
  assert.equal(jamie?.detail, "£4,000 across 1 savings account at Northfield Bank.");
  assert.match(jamie?.welcome ?? "", /^You have £4,000 across 1 savings account\./);
  for (const trait of ["Joint account", "Cash ISA", "No ISA", "Above protection limit"]) {
    assert.ok(
      savings.people.some((person) => person.line.includes(trait)),
      trait,
    );
  }
});

const spec: ProfileSpec = {
  file: "people.json",
  label: "Member profile",
  line: [{ text: "{town}" }],
  detail: [],
};
const person = { customerId: "c1", name: "A B", firstName: "A", town: "Ashby" };

/** An installation "acme" in a domain "d", with its people file where asked. */
function setup(people: unknown, where: "client" | "domain" | "nowhere" = "client") {
  const root = mkdtempSync(join(tmpdir(), "profiles-"));
  const clients = join(root, "clients");
  const domains = join(root, "domains");
  mkdirSync(join(clients, "acme"), { recursive: true });
  mkdirSync(join(domains, "d"), { recursive: true });
  writeFileSync(join(clients, "acme", "instance.json"), JSON.stringify({ domain: "d" }));
  writeFileSync(join(domains, "d", "pack.json"), JSON.stringify({ domain: "d", profile: spec }));
  const body = typeof people === "string" ? people : JSON.stringify({ people });
  if (where !== "nowhere") {
    writeFileSync(
      join(where === "client" ? join(clients, "acme") : join(domains, "d"), spec.file),
      body,
    );
  }
  return installationProfiles({ EUNOMIA_INSTALLATION: "acme" }, clients, domains);
}

test("the platform's own file is used; the domain's when it has none; neither is not an error", () => {
  assert.equal(setup([person]).file, "clients/acme/people.json");
  assert.equal(setup([person]).people[0]?.line, "Ashby");
  assert.equal(setup([person], "domain").file, "domains/d/people.json");
  const none = setup([person], "nowhere");
  assert.deepEqual([none.file, none.passed, none.people], [null, true, []]);
});

test("a bad file shows nobody and says why, never a half-filled line", () => {
  const cases: Array<[unknown, RegExp]> = [
    ["{not json", /no "people" list/],
    [[{ ...person, name: "" }], /name is missing/],
    [[{ ...person, town: ["x"] }], /text or true\/false/],
    [[person, person], /listed twice/],
    [[{ customerId: "c1", name: "A", firstName: "A" }], /"town" has no value/],
  ];
  for (const [people, expected] of cases) {
    const result = setup(people);
    assert.equal(result.passed, false);
    assert.deepEqual(result.people, []);
    assert.match(result.errors.join("; "), expected);
  }
});
