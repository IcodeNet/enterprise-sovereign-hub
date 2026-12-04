/**
 * clients/<id>/tools.json (docs/platform-tools.md): only the domain's own
 * record tools, only on the platform's registered hosts, over https, signed
 * with a secret that lives outside the repository. A file that fails binds
 * nothing.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { domainPack } from "../domain/domain-pack.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { verifySignedBody } from "./outbound.js";
import { loadToolBindings, platformRecordSource } from "./tool-bindings.js";

const councils = domainPack("councils");
const SECRET = "k".repeat(40);
const GOOD = {
  version: 1,
  secret: "TEST_COUNCIL_TOOLS_KEY",
  hosts: ["records.testcouncil.example"],
  tools: {
    getCouncilTaxBalance: { url: "https://records.testcouncil.example/v1/council-tax/balance" },
  },
};

async function withToolsFile(
  file: unknown,
  run: (clientsDir: string) => Promise<void> | void,
): Promise<void> {
  await withTempDir("eunomia-tools-", async (dir) => {
    mkdirSync(join(dir, "testcouncil"), { recursive: true });
    if (file !== undefined) {
      writeFileSync(
        join(dir, "testcouncil", "tools.json"),
        typeof file === "string" ? file : JSON.stringify(file),
      );
    }
    await run(dir);
  });
}

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  EUNOMIA_INSTALLATION: "testcouncil",
  TEST_COUNCIL_TOOLS_KEY: SECRET,
  ...extra,
});

test("no tools.json: nothing bound, nothing wrong", async () => {
  await withToolsFile(undefined, (dir) => {
    const loaded = loadToolBindings(councils, env(), dir);
    assert.equal(loaded.file, null);
    assert.equal(loaded.bindings.size, 0);
    assert.equal(platformRecordSource(loaded, env()), null);
  });
});

test("a good file binds the domain's tool; the secret's value is nowhere in what it returns", async () => {
  await withToolsFile(GOOD, (dir) => {
    const loaded = loadToolBindings(councils, env(), dir);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.passed, true);
    assert.equal(
      loaded.bindings.get("getCouncilTaxBalance")?.url.hostname,
      "records.testcouncil.example",
    );
    assert.equal(loaded.secretName, "TEST_COUNCIL_TOOLS_KEY");
    assert.doesNotMatch(JSON.stringify({ ...loaded, bindings: [...loaded.bindings] }), /kkkk/);
  });
});

test("each mistake is named and the file binds nothing", async () => {
  const cases: Array<[unknown, NodeJS.ProcessEnv, RegExp]> = [
    ["{", env(), /not valid JSON/],
    [{ ...GOOD, version: 2 }, env(), /version must be 1/],
    [{ ...GOOD, secret: "lower-case" }, env(), /secret must name an environment setting/],
    [GOOD, { EUNOMIA_INSTALLATION: "testcouncil" }, /TEST_COUNCIL_TOOLS_KEY is not set/],
    [GOOD, env({ TEST_COUNCIL_TOOLS_KEY: "short" }), /shorter than 32/],
    [{ ...GOOD, hosts: ["10.0.0.5"] }, env(), /is not a host name/],
    [{ ...GOOD, hosts: ["records.testcouncil.example:8443"] }, env(), /is not a host name/],
    [
      { ...GOOD, tools: { getAccountDetails: { url: "https://records.testcouncil.example/a" } } },
      env(),
      /getAccountDetails: not a record tool, data read or write of the councils domain/,
    ],
    [
      { ...GOOD, tools: { getCouncilTaxBalance: { url: "http://records.testcouncil.example/b" } } },
      env(),
      /url must be https/,
    ],
    [
      { ...GOOD, tools: { getCouncilTaxBalance: { url: "https://evil.example/b" } } },
      env(),
      /evil\.example is not in hosts/,
    ],
    [
      {
        ...GOOD,
        tools: { getCouncilTaxBalance: { url: "https://u:p@records.testcouncil.example/" } },
      },
      env(),
      /must not carry a user or password/,
    ],
    [
      GOOD,
      env({
        EUNOMIA_TOOLS_LOCAL_HOSTS: "records.testcouncil.example=127.0.0.1:8790",
        NODE_ENV: "production",
      }),
      /cannot be set in production/,
    ],
    [
      GOOD,
      env({ EUNOMIA_TOOLS_LOCAL_HOSTS: "records.testcouncil.example=10.0.0.1:80" }),
      /loopback/,
    ],
  ];
  for (const [file, settings, expected] of cases) {
    await withToolsFile(file, (dir) => {
      const loaded = loadToolBindings(councils, settings, dir);
      assert.equal(loaded.passed, false, String(expected));
      assert.match(loaded.errors.join("\n"), expected);
      assert.equal(loaded.bindings.size, 0);
      assert.equal(platformRecordSource(loaded, settings), null);
    });
  }
});

test("a bound tool reads the platform's system, signed, for the customer the turn names", async () => {
  const received: Array<{ signed: boolean; body: unknown }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({
        signed: verifySignedBody(String(req.headers["eunomia-signature"]), body, SECRET),
        body: JSON.parse(body),
      });
      res.writeHead(200, { "content-type": "application/json" }).end('{"band":"C"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const settings = env({
      EUNOMIA_TOOLS_LOCAL_HOSTS: `records.testcouncil.example=127.0.0.1:${port}`,
    });
    await withToolsFile(GOOD, async (dir) => {
      const loaded = loadToolBindings(councils, settings, dir);
      assert.deepEqual(loaded.localHosts, ["records.testcouncil.example"]);
      const source = platformRecordSource(loaded, settings);
      assert.ok(source);
      assert.equal(source.bound("getCouncilTaxBalance"), true);
      assert.equal(source.bound("getBinDay"), false);
      const answer = await source.read("getCouncilTaxBalance", "customer-001");
      assert.deepEqual(answer, { data: { band: "C" }, origin: "records.testcouncil.example" });
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  assert.deepEqual(received, [
    { signed: true, body: { tool: "getCouncilTaxBalance", customer_id: "customer-001" } },
  ]);
});
