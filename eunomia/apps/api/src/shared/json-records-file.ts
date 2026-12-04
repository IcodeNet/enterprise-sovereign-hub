import { readFile } from "node:fs/promises";

import { hasErrorCode } from "./node-error.js";

interface JsonRecordsEnvelope {
  records?: unknown;
}

export async function readJsonRecordsOrEmptyOnMissing<T>(path: string): Promise<T[]> {
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text) as JsonRecordsEnvelope;
    return Array.isArray(parsed.records) ? (parsed.records as T[]) : [];
  } catch (error) {
    // Only a missing file means "no records yet". Corrupt JSON, permissions,
    // or wrong path type must throw so callers never overwrite bad data as empty.
    if (hasErrorCode(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}
