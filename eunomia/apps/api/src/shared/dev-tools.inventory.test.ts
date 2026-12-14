/**
 * Pins today's developer-tools switch (E04, policy engine, issue #5), from
 * dev-tools.ts: when the /v1/dev/* routes and GET /v1/models exist at all.
 * Those routes check no role, so this switch is the rule that keeps them away
 * from customers in production. The inventory is
 * docs/industrialisation/14-e04-policy-inventory.md (R9); every developer-tool
 * route is listed in auth/route-role-matrix.test.ts, which also proves each
 * answers 404 ("not found": the route does not exist) when the switch is off.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { withRouteTableApp } from "../auth/test-route-table.js";
import { devToolsEnabled } from "./dev-tools.js";

test("developer-tools switch today: EUNOMIA_DEV_TOOLS wins, else on outside production", () => {
  const rows: Array<[NodeJS.ProcessEnv, boolean]> = [
    [{}, true],
    [{ NODE_ENV: "test" }, true],
    [{ NODE_ENV: "production" }, false],
    [{ NODE_ENV: "production", EUNOMIA_DEV_TOOLS: "on" }, true],
    [{ NODE_ENV: "production", EUNOMIA_DEV_TOOLS: " ON " }, true],
    [{ NODE_ENV: "development", EUNOMIA_DEV_TOOLS: "off" }, false],
    // Anything other than "on" or "off" is ignored, and the environment decides.
    [{ NODE_ENV: "production", EUNOMIA_DEV_TOOLS: "yes" }, false],
    [{ NODE_ENV: "development", EUNOMIA_DEV_TOOLS: "no" }, true],
  ];
  for (const [env, expected] of rows) {
    assert.equal(devToolsEnabled(env), expected, JSON.stringify(env));
  }
});

type RouteTableApp = Parameters<Parameters<typeof withRouteTableApp>[0]>[0];

/** A reviewer asks for one developer route; the answer's status code. */
async function askDevRoute(app: RouteTableApp): Promise<number> {
  const response = await app.inject({
    method: "GET",
    url: "/v1/dev/questions",
    headers: { authorization: "Bearer demo-reviewer-001" },
  });
  return response.statusCode;
}

test("developer-tools switch today: off, a developer route is not served even to a reviewer", async () => {
  const on = await withRouteTableApp(askDevRoute);
  const off = await withRouteTableApp(askDevRoute, {
    devTools: false,
  });
  assert.notEqual(on, 404, "switched on, the route exists");
  assert.equal(off, 404, "switched off, the route does not exist");
});
