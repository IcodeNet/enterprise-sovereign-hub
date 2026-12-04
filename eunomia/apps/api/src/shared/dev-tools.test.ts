import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { devToolsEnabled } from "./dev-tools.js";
import { withTempDir } from "./test-temp-dir.js";

test("developer tools: on outside production, off in production, unless set", () => {
  assert.equal(devToolsEnabled({ NODE_ENV: "development" }), true);
  assert.equal(devToolsEnabled({ NODE_ENV: "production" }), false);
  assert.equal(devToolsEnabled({ NODE_ENV: "production", EUNOMIA_DEV_TOOLS: "on" }), true);
  assert.equal(devToolsEnabled({ NODE_ENV: "development", EUNOMIA_DEV_TOOLS: "off" }), false);
});

async function probe(devTools: boolean) {
  let out: Record<string, unknown> = {};
  await withTempDir("eunomia-devtools-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      devTools,
    });
    const auth = { authorization: "Bearer demo-customer-001" };
    try {
      const turn = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: auth,
        payload: { message: "What is my balance?" },
      });
      const body = turn.json() as Record<string, unknown>;
      out = {
        body,
        trace: (
          await app.inject({
            method: "GET",
            url: `/v1/traces/${String(body.traceId)}`,
            headers: auth,
          })
        ).statusCode,
        models: (await app.inject({ method: "GET", url: "/v1/models", headers: auth })).statusCode,
        // The live event stream never ends when it exists, so it is only asked for when it should not.
        stream: devTools
          ? null
          : (await app.inject({ method: "GET", url: "/v1/realtime/stream", headers: auth }))
              .statusCode,
      };
    } finally {
      await app.close();
    }
  });
  return out as {
    body: Record<string, unknown>;
    trace: number;
    models: number;
    stream: number | null;
  };
}

test("production setting: no developer-only route answers and no developer-only field is sent", async () => {
  const off = await probe(false);
  assert.equal(off.trace, 404);
  assert.equal(off.models, 404);
  assert.equal(off.stream, 404);
  for (const field of ["telemetry", "explanation", "classifierUsage"]) {
    assert.equal(field in off.body, false, `${field} must not be sent`);
  }
  // What the customer needs is still there.
  assert.match(String(off.body.reply), /£157,500\.00/);
  for (const field of ["toolResult", "hints", "challenge", "traceId"]) {
    assert.ok(field in off.body, `${field} is for the customer`);
  }
});

test("development setting keeps the developer tools", async () => {
  const on = await probe(true);
  assert.equal(on.trace, 200);
  assert.equal(on.models, 200);
  assert.ok("telemetry" in on.body && "explanation" in on.body);
});
