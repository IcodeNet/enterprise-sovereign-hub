import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { withTempDir } from "./test-temp-dir.js";
import { writeJsonRecordsAtomically } from "./write-json-records-file.js";

test("writeJsonRecordsAtomically creates parent directory and writes records", async () => {
  await withTempDir("eunomia-write-records-", async (dir) => {
    const path = join(dir, "nested", "records.json");
    await writeJsonRecordsAtomically(path, [{ id: 1 }]);

    const text = await readFile(path, "utf8");
    assert.deepEqual(JSON.parse(text), { records: [{ id: 1 }] });
  });
});

test("writeJsonRecordsAtomically replaces existing records", async () => {
  await withTempDir("eunomia-write-records-", async (dir) => {
    const path = join(dir, "records.json");
    await writeFile(path, JSON.stringify({ records: [{ id: 0 }] }), "utf8");
    await writeJsonRecordsAtomically(path, [{ id: 2 }, { id: 3 }]);

    const text = await readFile(path, "utf8");
    assert.deepEqual(JSON.parse(text), { records: [{ id: 2 }, { id: 3 }] });
  });
});

test("should keep concurrent writes valid when they target the same file", async () => {
  await withTempDir("eunomia-write-records-", async (dir) => {
    const path = join(dir, "records.json");
    await Promise.all(
      Array.from({ length: 8 }, (_, id) => writeJsonRecordsAtomically(path, [{ id }])),
    );

    const text = await readFile(path, "utf8");
    const stored = JSON.parse(text) as { records: Array<{ id: number }> };
    assert.equal(stored.records.length, 1);
    assert.ok(Number.isInteger(stored.records[0].id));
  });
});
