import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { readJsonRecordsOrEmptyOnMissing } from "./json-records-file.js";
import { withTempDir } from "./test-temp-dir.js";

test("readJsonRecordsOrEmptyOnMissing returns [] when file is missing", async () => {
  await withTempDir("eunomia-json-records-", async (dir) => {
    const path = join(dir, "missing.json");
    const records = await readJsonRecordsOrEmptyOnMissing(path);
    assert.deepEqual(records, []);
  });
});

test("readJsonRecordsOrEmptyOnMissing returns records when records is an array", async () => {
  await withTempDir("eunomia-json-records-", async (dir) => {
    const path = join(dir, "records.json");
    await writeFile(path, JSON.stringify({ records: [{ id: 1 }, { id: 2 }] }), "utf8");

    const records = await readJsonRecordsOrEmptyOnMissing<{ id: number }>(path);
    assert.deepEqual(records, [{ id: 1 }, { id: 2 }]);
  });
});

test("readJsonRecordsOrEmptyOnMissing returns [] when records is not an array", async () => {
  await withTempDir("eunomia-json-records-", async (dir) => {
    const path = join(dir, "records.json");
    await writeFile(path, JSON.stringify({ records: { id: 1 } }), "utf8");

    const records = await readJsonRecordsOrEmptyOnMissing(path);
    assert.deepEqual(records, []);
  });
});

test("readJsonRecordsOrEmptyOnMissing surfaces corrupt JSON", async () => {
  await withTempDir("eunomia-json-records-", async (dir) => {
    const path = join(dir, "records.json");
    await writeFile(path, "{not-json", "utf8");

    await assert.rejects(() => readJsonRecordsOrEmptyOnMissing(path), SyntaxError);
  });
});

test("readJsonRecordsOrEmptyOnMissing surfaces unreadable path type", async () => {
  await withTempDir("eunomia-json-records-", async (dir) => {
    const path = join(dir, "not-a-file");
    await mkdir(path);

    await assert.rejects(() => readJsonRecordsOrEmptyOnMissing(path), /EISDIR|illegal operation/i);
  });
});
