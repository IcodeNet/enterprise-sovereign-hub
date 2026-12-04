import assert from "node:assert/strict";
import test from "node:test";
import { devToolsAllowed, showDevTools } from "./dev-tools";

test("developer tools: on in development, off in production, unless the setting says otherwise", () => {
  assert.equal(devToolsAllowed({ nodeEnv: "development" }), true);
  assert.equal(devToolsAllowed({ nodeEnv: "production" }), false);
  assert.equal(
    devToolsAllowed({ nodeEnv: "production", devTools: "on" }),
    true,
    "a showcase deployment",
  );
  assert.equal(devToolsAllowed({ nodeEnv: "development", devTools: "off" }), false);
});

test("the customer view hides every developer tool; it can never turn them on in production", () => {
  assert.equal(showDevTools(true, false), true);
  assert.equal(showDevTools(true, true), false, "previewing the customer view");
  assert.equal(showDevTools(false, false), false, "production");
  assert.equal(showDevTools(false, true), false);
});
