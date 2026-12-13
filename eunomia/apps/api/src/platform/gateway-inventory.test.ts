/**
 * E06 gateway inventory (docs/industrialisation/17-e06-gateway-inventory.md):
 * tests that pin how a tool call is authorised, failed and recorded today,
 * so the hardening PRs that follow change it on purpose and visibly. Nothing
 * here changes behaviour. A test whose name starts "GAP" pins something the
 * inventory lists as a gap; the PR named in it updates the test.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { eunomiaTools, getPortfolioOptimisation } from "@eunomia/tools";
import {
  evaluateToolAuthority,
  getToolAuthorityRegistry,
  type ToolName,
} from "../agent/tool-authority-policy.js";
import { domainPack } from "../domain/domain-pack.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { maskTraceData } from "../trace/trace-mask.js";
import { OutboundError } from "./outbound.js";
import { loadToolBindings, platformRecordSource } from "./tool-bindings.js";

const councils = domainPack("councils");
const SECRET = "q".repeat(40);
const HOST = "records.testcouncil.example";

test("every tool in the tools package has exactly one authority rule, and no rule names a tool that does not exist", () => {
  const tools = Object.keys(eunomiaTools).sort();
  const ruled = getToolAuthorityRegistry()
    .map((rule) => rule.tool)
    .sort();
  assert.deepEqual(ruled, tools);
});

test("a tool name the authority registry does not know is refused, and would need a reviewer", () => {
  const decision = evaluateToolAuthority("balance", "deleteAllAccounts" as ToolName);
  assert.deepEqual(decision, {
    allowed: false,
    reason: "tool deleteAllAccounts is not in the authority registry",
    requiresReviewerApproval: true,
  });
});

test("GAP (inventory PR 1): a tool called directly runs without any authority check", async () => {
  /**
   * The authority check (intent -> tool) is made by the agent before it
   * calls a tool (agent/eunomia-agent.ts). The tool itself does not check:
   * any code that imports it can run it. Today four callers do so on purpose:
   * the readiness probe (server.ts), the approved-plan executor
   * (approval/executors.ts), the write cards (writes/kinds.ts) and the
   * evaluation gate's preflight check (packages/evals/src/preflight-probe.ts).
   * A single gateway would make the check
   * impossible to skip; until then, this pins that it can be skipped.
   */
  const plan = await getPortfolioOptimisation.execute(
    { customerConsented: true, riskProfile: "balanced", includeIsa: false },
    { customerId: "customer-001" },
  );
  assert.ok(plan.allocations.length > 0);
});

async function withToolsFile(file: unknown, run: (dir: string) => Promise<void>): Promise<void> {
  await withTempDir("eunomia-gateway-", async (dir) => {
    mkdirSync(join(dir, "testcouncil"), { recursive: true });
    writeFileSync(join(dir, "testcouncil", "tools.json"), JSON.stringify(file));
    await run(dir);
  });
}

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  EUNOMIA_INSTALLATION: "testcouncil",
  TEST_COUNCIL_TOOLS_KEY: SECRET,
  ...extra,
});

const toolsFile = (tools: Record<string, unknown>) => ({
  version: 1,
  secret: "TEST_COUNCIL_TOOLS_KEY",
  hosts: [HOST],
  tools,
});

test("tools.json: a key starting with an underscore is a comment and binds nothing; an unknown tool fails the whole file", async () => {
  const url = `https://${HOST}/v1/council-tax/balance`;
  await withToolsFile(
    toolsFile({ _note: "comment", getCouncilTaxBalance: { url } }),
    async (dir) => {
      const loaded = loadToolBindings(councils, env(), dir);
      assert.equal(loaded.passed, true);
      assert.deepEqual([...loaded.bindings.keys()], ["getCouncilTaxBalance"]);
    },
  );
  await withToolsFile(
    toolsFile({ getCouncilTaxBalance: { url }, transferMoney: { url } }),
    async (dir) => {
      const loaded = loadToolBindings(councils, env(), dir);
      assert.equal(loaded.passed, false);
      assert.equal(loaded.bindings.size, 0);
      assert.ok(loaded.errors.some((e) => e.startsWith("transferMoney: not a record tool")));
    },
  );
});

test("a platform read that fails is sent once (no retry at this layer), and its error carries neither the secret nor the platform's reply", async () => {
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      requests += 1;
      res
        .writeHead(500, { "content-type": "application/json" })
        .end(JSON.stringify({ detail: `stack trace with ${SECRET}` }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const settings = env({ EUNOMIA_TOOLS_LOCAL_HOSTS: `${HOST}=127.0.0.1:${port}` });
    await withToolsFile(
      toolsFile({ getCouncilTaxBalance: { url: `https://${HOST}/v1/council-tax/balance` } }),
      async (dir) => {
        const source = platformRecordSource(loadToolBindings(councils, settings, dir), settings);
        assert.ok(source);
        await assert.rejects(source.read("getCouncilTaxBalance", "customer-001"), (error) => {
          assert.ok(error instanceof OutboundError);
          assert.equal(error.reason, "status");
          assert.equal(error.status, 500);
          assert.equal(error.message, "status 500");
          const everything = `${error.message} ${error.stack ?? ""} ${JSON.stringify(error)}`;
          assert.equal(everything.includes(SECRET), false);
          assert.equal(everything.includes("stack trace"), false);
          return true;
        });
      },
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  // The single retry is the chat pipeline's (routes/chat-turn.ts, run-tool), not the gateway's.
  assert.equal(requests, 1);
});

test("inventory PR 4: the trace mask hides credential fields (secret, apiKey, the signature header, cookies) as well as token, password and authorization", () => {
  /**
   * Was a GAP: the mask's field list was about personal data only, so a
   * future input or output with a field named like a credential would have
   * reached the trace unmasked. Now any field whose name ends like a
   * credential is masked, ignoring case, dashes and underscores. Counters
   * such as totalTokens stay readable.
   */
  const masked = maskTraceData({
    token: "t-value",
    password: "p-value",
    authorization: "a-value",
    secret: "s-value",
    apiKey: "k-value",
    api_key: "k2-value",
    "X-API-KEY": "k3-value",
    "eunomia-signature": "v1=abc",
    cookie: "c-value",
    "set-cookie": "sc-value",
    client_secret: "cs-value",
    refresh_token: "rt-value",
    nested: { AccessToken: "at-value", totalTokens: 42, idempotencyKey: "idem-1" },
  });
  assert.deepEqual(masked, {
    token: "[masked]",
    password: "[masked]",
    authorization: "[masked]",
    secret: "[masked]",
    apiKey: "[masked]",
    api_key: "[masked]",
    "X-API-KEY": "[masked]",
    "eunomia-signature": "[masked]",
    cookie: "[masked]",
    "set-cookie": "[masked]",
    client_secret: "[masked]",
    refresh_token: "[masked]",
    nested: { AccessToken: "[masked]", totalTokens: 42, idempotencyKey: "idem-1" },
  });
});
