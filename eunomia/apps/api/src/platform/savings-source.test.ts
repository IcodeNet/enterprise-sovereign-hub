import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import {
  getAccountDetails,
  getFscsCoverage,
  getInterestHistory,
  mockStore,
  platformSavingsData,
  savingsStore,
} from "@eunomia/tools";
import { domainPack } from "../domain/domain-pack.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { verifySignedBody } from "./outbound.js";
import {
  loadToolBindings,
  platformRecordSource,
  platformSavingsSource,
  platformWriteSink,
} from "./tool-bindings.js";

const savings = domainPack("savings");
const SECRET = "s".repeat(40);
const HOST = "data.testsavings.example";
const FILE = {
  version: 1,
  secret: "TEST_SAVINGS_TOOLS_KEY",
  hosts: [HOST],
  tools: {
    listAccounts: { url: `https://${HOST}/v1/accounts` },
    listProducts: { url: `https://${HOST}/v1/products` },
  },
};
const product = mockStore.getProduct("notice-90")!;
const joint = {
  holderIds: ["anna", "ben"],
  bankGroup: product.bankGroup,
  accountId: "acc-joint",
  productId: product.productId,
  balanceMinorUnits: 10_000_000,
  currency: "GBP",
  openedOn: "2025-01-10",
};

const env = (port?: number): NodeJS.ProcessEnv => ({
  EUNOMIA_INSTALLATION: "testsavings",
  TEST_SAVINGS_TOOLS_KEY: SECRET,
  ...(port ? { EUNOMIA_TOOLS_LOCAL_HOSTS: `${HOST}=127.0.0.1:${port}` } : {}),
});

async function withFile(file: unknown, run: (dir: string) => Promise<void> | void) {
  await withTempDir("eunomia-savings-", async (dir) => {
    mkdirSync(join(dir, "testsavings"), { recursive: true });
    writeFileSync(join(dir, "testsavings", "tools.json"), JSON.stringify(file));
    await run(dir);
  });
}

/** A fictional platform: answers each read, and counts what it was asked. */
async function withPlatform(
  replies: Record<string, unknown>,
  run: (port: number, asked: Array<{ signed: boolean; body: unknown }>) => Promise<void>,
) {
  const asked: Array<{ signed: boolean; body: unknown }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body) as { tool: string };
      asked.push({
        signed: verifySignedBody(String(req.headers["eunomia-signature"]), body, SECRET),
        body: parsed,
      });
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(replies[parsed.tool]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run((server.address() as AddressInfo).port, asked);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("a savings platform's two reads feed every tool for the turn, read once, signed for the customer", async () => {
  const replies = {
    listAccounts: {
      accounts: [joint],
      coHolderTotals: [{ holderId: "ben", bankGroup: product.bankGroup, minorUnits: 13_000_000 }],
    },
    listProducts: { products: [product] },
  };
  await withPlatform(replies, async (port, asked) => {
    await withFile(FILE, async (dir) => {
      const loaded = loadToolBindings(savings, env(port), dir);
      assert.deepEqual(loaded.errors, []);
      // Data reads are not record tools: no record question is sent to them.
      assert.equal(platformRecordSource(loaded, env(port)), null);
      const source = platformSavingsSource(loaded, env(port));
      assert.ok(source);
      const ctx = { customerId: "anna", savings: source("anna") };
      const accounts = await getAccountDetails.execute({}, ctx);
      assert.deepEqual(
        accounts.map((a) => [a.accountId, a.balance.minorUnits]),
        [["acc-joint", 10_000_000]],
      );
      const coverage = await getFscsCoverage.execute({}, ctx);
      assert.equal(coverage.jointAccounts.accounts[0]!.otherHoldersWithinLimit, false);
      assert.deepEqual(asked, [
        { signed: true, body: { tool: "listAccounts", customer_id: "anna" } },
        { signed: true, body: { tool: "listProducts", customer_id: "anna" } },
      ]);
    });
  });
});

test("a platform reply that fails its check makes the tool fail closed, naming ids only", async () => {
  const replies = {
    // Someone else's account, and no total for Ben.
    listAccounts: { accounts: [{ ...joint, holderIds: ["carol", "ben"] }, joint] },
    listProducts: { products: [product] },
  };
  await withPlatform(replies, async (port) => {
    await withFile(FILE, async (dir) => {
      const source = platformSavingsSource(loadToolBindings(savings, env(port), dir), env(port));
      assert.ok(source);
      await assert.rejects(
        getAccountDetails.execute({}, { customerId: "anna", savings: source("anna") }),
        (error: Error) => {
          assert.match(error.message, /account acc-joint: not held by the signed customer/);
          assert.match(error.message, /no co-holder total for ben at /);
          assert.doesNotMatch(error.message, /10000000/);
          return true;
        },
      );
    });
  });
});

test("the data reads go together, and only a savings pack has them", async () => {
  const onlyAccounts = { ...FILE, tools: { listAccounts: FILE.tools.listAccounts } };
  await withFile(onlyAccounts, (dir) => {
    const loaded = loadToolBindings(savings, env(), dir);
    assert.deepEqual(loaded.errors, ["listProducts must be bound with listAccounts"]);
    assert.equal(platformSavingsSource(loaded, env()), null);
  });
  await withFile(FILE, (dir) => {
    const loaded = loadToolBindings(domainPack("councils"), env(), dir);
    assert.match(
      loaded.errors.join("; "),
      /listAccounts: not a record tool, data read or write of the councils domain/,
    );
  });
});

test("a write binds only with the data reads, so its card shows the platform's own accounts", async () => {
  const notice = { url: `https://${HOST}/v1/notice` };
  await withFile({ ...FILE, tools: { giveNotice: notice } }, (dir) => {
    const loaded = loadToolBindings(savings, env(), dir);
    assert.deepEqual(loaded.errors, [
      "giveNotice: a write needs listAccounts, listProducts bound too, so its card shows the platform's own accounts",
    ]);
    assert.equal(platformWriteSink(loaded, env()), null);
  });
  await withFile(
    { ...FILE, tools: { ...FILE.tools, giveNotice: { ...notice, undoable: "yes" } } },
    (dir) => {
      assert.deepEqual(loadToolBindings(savings, env(), dir).errors, [
        "giveNotice: undoable is for a write only, and is true or false",
      ]);
    },
  );
  await withFile({ ...FILE, tools: { ...FILE.tools, giveNotice: notice } }, (dir) => {
    const loaded = loadToolBindings(savings, env(), dir);
    assert.deepEqual(loaded.errors, []);
    const sink = platformWriteSink(loaded, env());
    assert.equal(sink?.bound("giveNotice"), true);
    assert.equal(sink?.undoable("giveNotice"), false, "a platform that says nothing cannot undo");
    // A write is neither a record tool nor a data read.
    assert.equal(loaded.bindings.has("giveNotice"), false);
    assert.equal(loaded.reads.has("giveNotice"), false);
  });
});

test("interest the platform credited is shown as sent, not worked out from the rates", async () => {
  const listAccounts = {
    accounts: [joint],
    coHolderTotals: [{ holderId: "ben", bankGroup: product.bankGroup, minorUnits: 13_000_000 }],
    // Paid in October only: September had no credit, so it shows nothing paid.
    interestCredits: [{ accountId: "acc-joint", month: "2026-10", minorUnits: 12_345 }],
  };
  const replies = { listAccounts, listProducts: { products: [product] } };
  await withPlatform(replies, async (port) => {
    await withFile(FILE, async (dir) => {
      const source = platformSavingsSource(loadToolBindings(savings, env(port), dir), env(port));
      assert.ok(source);
      const history = await getInterestHistory.execute(
        { asOf: "2026-11-15", months: 2 },
        { customerId: "anna", savings: source("anna") },
      );
      assert.deepEqual(
        history.months.map((m) => [m.month, m.totalMinorUnits]),
        [
          ["2026-09", 0],
          ["2026-10", 12_345],
        ],
      );
      // Without credits sent, the same account's interest is worked out from its rate.
      const worked = await getInterestHistory.execute(
        { asOf: "2026-11-15", months: 2 },
        { customerId: "anna", savings: async () => savingsStoreOf([joint]) },
      );
      assert.ok(worked.months.every((m) => m.totalMinorUnits > 0));
    });
  });
});

test("an interest credit for an account not sent, or sent twice, fails closed", async () => {
  const replies = {
    listAccounts: {
      accounts: [joint],
      coHolderTotals: [{ holderId: "ben", bankGroup: product.bankGroup, minorUnits: 13_000_000 }],
      interestCredits: [
        { accountId: "acc-other", month: "2026-10", minorUnits: 1 },
        { accountId: "acc-joint", month: "2026-10", minorUnits: 1 },
        { accountId: "acc-joint", month: "2026-10", minorUnits: 2 },
      ],
    },
    listProducts: { products: [product] },
  };
  await withPlatform(replies, async (port) => {
    await withFile(FILE, async (dir) => {
      const source = platformSavingsSource(loadToolBindings(savings, env(port), dir), env(port));
      assert.ok(source);
      await assert.rejects(
        getInterestHistory.execute(
          { asOf: "2026-11-15", months: 2 },
          { customerId: "anna", savings: source("anna") },
        ),
        (error: Error) => {
          assert.match(
            error.message,
            /interest credit for acc-other: not one of the accounts sent/,
          );
          assert.match(error.message, /interest credit for acc-joint in 2026-10 twice/);
          return true;
        },
      );
    });
  });
});

/** The same data as a platform would send, read straight into a store (no credits). */
function savingsStoreOf(accounts: (typeof joint)[]) {
  return savingsStore(
    platformSavingsData("anna", {
      accounts: {
        accounts,
        coHolderTotals: [{ holderId: "ben", bankGroup: product.bankGroup, minorUnits: 13_000_000 }],
      },
      products: { products: [product] },
    }),
  );
}
