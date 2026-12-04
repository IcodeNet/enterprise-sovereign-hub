import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { z } from "zod";
import { mkdir } from "node:fs/promises";
import {
  loadSampleData,
  loadSampleList,
  mockStore,
  sampleDataFiles,
  sampleDataProblems,
} from "./mock-store.js";

test("the savings sample data is read from the domain's files, notes for people left out", () => {
  const alex = mockStore.getAccountsForCustomer("customer-001");
  assert.ok(alex.length > 0);
  assert.equal(
    alex.some((account) => "_note" in account),
    false,
  );
  assert.equal(mockStore.getProduct("harborview-cash-isa")?.openToNewMoney, false);
  assert.equal(mockStore.listProducts().length, 5);
});

test("the links between the files are checked: a missing product, a duplicate id, impossible limits, part notice off a notice product", () => {
  const product = mockStore.getProduct("notice-90")!;
  const account = mockStore.getAccountsForCustomer("customer-001")[0]!;
  assert.deepEqual(
    sampleDataProblems({
      accounts: [account, { ...account }, { ...account, accountId: "acc-x", productId: "gone" }],
      products: [
        { ...product, productId: account.productId },
        { ...product, minDepositMinorUnits: 5, maxDepositMinorUnits: 1, noticeDays: undefined },
        { ...product, productId: "fixed-x", access: "fixed", termMonths: 12 },
      ],
      faqs: [],
    }),
    [
      `account ${account.accountId} twice`,
      "account acc-x: no product gone",
      "product notice-90: minimum deposit above maximum",
      "product notice-90: a notice product with no notice days",
      "product fixed-x: notice on part of a balance, but not a notice product",
    ],
  );
});

test("a sample-data file that fails its check throws with every problem", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sample-data-"));
  try {
    await writeFile(
      join(dir, "faqs.json"),
      JSON.stringify({ _note: "x", faqs: [{ faqId: "f1", title: "", body: 3 }] }),
    );
    const schema = z.object({ faqId: z.string(), title: z.string().min(1), body: z.string() });
    assert.throws(
      () => loadSampleList("faqs", schema, pathToFileURL(join(dir, "faqs.json"))),
      /fails its check: 0\.title: .*; 0\.body: /,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a savings platform's own file wins over the domain's, file by file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sample-clients-"));
  try {
    const clients = pathToFileURL(`${dir}/`);
    // Today every savings installation reads the domain's files.
    for (const installation of ["eunomia", "tidewell"]) {
      const files = sampleDataFiles({ EUNOMIA_INSTALLATION: installation });
      assert.match(files.accounts.pathname, /domains\/savings\/sample-data\/accounts\.json$/);
    }
    await mkdir(join(dir, "harbour", "sample-data"), { recursive: true });
    const own = mockStore.listProducts().filter((p) => p.productId === "notice-90");
    await writeFile(
      join(dir, "harbour", "sample-data", "products.json"),
      JSON.stringify({ products: own }),
    );
    const files = sampleDataFiles({ EUNOMIA_INSTALLATION: "harbour" }, clients);
    assert.match(files.products.pathname, /harbour\/sample-data\/products\.json$/);
    assert.match(files.accounts.pathname, /domains\/savings\/sample-data\/accounts\.json$/);
    // The domain's accounts name products this platform does not list: refused, never half-loaded.
    assert.throws(() => loadSampleData(files), /savings sample data: account acc-\d+: no product /);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
