import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { FileJsonRecordStore } from "./file-json-record-store.js";
import { withTempDir } from "./test-temp-dir.js";

test("FileJsonRecordStore list returns [] when backing file is missing", async () => {
  await withTempDir("eunomia-file-json-store-", async (dir) => {
    const path = join(dir, "records.json");
    const store = new FileJsonRecordStore<{ id: number }>(path);
    const records = await store.list();
    assert.deepEqual(records, []);
  });
});

test("FileJsonRecordStore save writes records and list reads them back", async () => {
  await withTempDir("eunomia-file-json-store-", async (dir) => {
    const path = join(dir, "records.json");
    const store = new FileJsonRecordStore<{ id: number }>(path);
    await store.save([{ id: 1 }, { id: 2 }]);

    const listed = await store.list();
    assert.deepEqual(listed, [{ id: 1 }, { id: 2 }]);

    const raw = await readFile(path, "utf8");
    assert.deepEqual(JSON.parse(raw), { records: [{ id: 1 }, { id: 2 }] });
  });
});

test("FileJsonRecordStore list surfaces corrupt JSON instead of hiding it", async () => {
  await withTempDir("eunomia-file-json-store-", async (dir) => {
    const path = join(dir, "records.json");
    await writeFile(path, "{bad-json", "utf8");
    const store = new FileJsonRecordStore<{ id: number }>(path);

    await assert.rejects(() => store.list(), SyntaxError);
  });
});
