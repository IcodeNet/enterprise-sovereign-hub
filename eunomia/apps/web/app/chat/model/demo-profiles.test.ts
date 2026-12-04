import assert from "node:assert/strict";
import test from "node:test";
import { getDemoTokens, getDefaultDemoToken, joinProfiles } from "./demo-profiles.js";

test("configured demo profiles include only allowed customer tokens", () => {
  assert.deepEqual(
    getDemoTokens(["demo-customer-002"]).map((demo) => demo.token),
    ["demo-customer-002"],
  );
});

test("default profile falls back to the first token the API accepts", () => {
  const profiles = getDemoTokens(["demo-customer-002"]);
  assert.equal(getDefaultDemoToken("demo-customer-001", profiles), "demo-customer-002");
  assert.equal(getDefaultDemoToken("custom-valid-token", profiles), "demo-customer-002");
});

test("custom token is preserved when no built-in profile is available", () => {
  assert.equal(getDefaultDemoToken("custom-valid-token", []), "custom-valid-token");
  assert.equal(getDefaultDemoToken("demo-customer-001", []), "");
});

const person = (customerId: string) => ({
  customerId,
  name: "A B",
  firstName: "A",
  line: "14 Mill Lane",
  detail: "",
  welcome: null,
});

test("every test sign-in is distinct, and only people with one reach the picker", () => {
  const tokens = getDemoTokens(undefined);
  assert.equal(new Set(tokens.map((demo) => demo.token)).size, tokens.length);
  const joined = joinProfiles([person("customer-002"), person("nobody")], tokens);
  assert.deepEqual(
    joined.map((profile) => profile.token),
    ["demo-customer-002"],
  );
});
