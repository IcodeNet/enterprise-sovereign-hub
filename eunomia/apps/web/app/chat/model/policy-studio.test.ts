import assert from "node:assert/strict";
import test from "node:test";
import { devToolsLine, fallbackLine, policyErrorMessage } from "./policy-studio";

test("a customer is told the Policy Studio is for reviewers; switched off, that it is not served", () => {
  assert.match(policyErrorMessage(403), /for reviewers/);
  assert.match(policyErrorMessage(404), /developer tools are off/);
  assert.equal(policyErrorMessage(502), "Today's rules could not be read (HTTP 502).");
});

test("the switch says what decided it", () => {
  const base = { enabled: true, fromEnvironment: true, developerRoutes: ["a", "b"] };
  assert.equal(
    devToolsLine({ ...base, setting: "on", nodeEnvIsProduction: true }),
    'On: EUNOMIA_DEV_TOOLS is "on". 2 routes exist only while it is on.',
  );
  assert.match(
    devToolsLine({ ...base, setting: null, nodeEnvIsProduction: true }),
    /NODE_ENV is production \(off by default there\)/,
  );
});

test("where a question outside the pack goes", () => {
  const pack = {
    intents: ["faq"],
    features: { goals: false, suggestions: "starters", builtinFaq: false },
    dataReads: [],
    recordTools: [],
    writeTools: [],
  };
  assert.match(
    fallbackLine({ ...pack, fallbackIntent: null }),
    /treated as unknown, which is refused/,
  );
  assert.match(
    fallbackLine({ ...pack, fallbackIntent: "faq" }),
    /goes to faq \(asks a general question/,
  );
});
