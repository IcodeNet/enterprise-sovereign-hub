import assert from "node:assert/strict";
import test from "node:test";
import { langfuseLinks } from "./langfuse-link";

const trace = "a11847b3-5a7e-4a27-99b8-3cab63367321";

test("in development the pane links to local Langfuse and to the turn's own trace", () => {
  const links = langfuseLinks({ nodeEnv: "development" });
  assert.equal(links?.projectUrl, "http://localhost:3001/project/eunomia-demo/traces");
  // Langfuse stores the turn under its OpenTelemetry id: our trace id without dashes.
  assert.equal(
    links?.traceUrl(trace),
    "http://localhost:3001/project/eunomia-demo/traces/a11847b35a7e4a2799b83cab63367321",
  );
  // The conversation is the Langfuse session, under its own id (dashes kept).
  assert.equal(
    links?.sessionUrl("6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11"),
    "http://localhost:3001/project/eunomia-demo/sessions/6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c11",
  );
});

test("in production there are no Langfuse links unless developer tools are switched on", () => {
  assert.equal(langfuseLinks({ nodeEnv: "production" }), null);
  assert.equal(langfuseLinks({ nodeEnv: "production", devTools: "off" }), null);
  assert.notEqual(langfuseLinks({ nodeEnv: "production", devTools: "on" }), null);
});

test("developer tools can be switched off in development, and the address and project configured", () => {
  assert.equal(langfuseLinks({ nodeEnv: "development", devTools: "off" }), null);
  const links = langfuseLinks({
    nodeEnv: "development",
    baseUrl: "https://langfuse.internal/",
    projectId: "client-a",
  });
  assert.equal(links?.projectUrl, "https://langfuse.internal/project/client-a/traces");
});
