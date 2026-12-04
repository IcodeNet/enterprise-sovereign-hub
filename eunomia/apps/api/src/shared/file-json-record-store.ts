import type { JsonRecordStore } from "./json-record-store.js";
import { readJsonRecordsOrEmptyOnMissing } from "./json-records-file.js";
import { writeJsonRecordsAtomically } from "./write-json-records-file.js";

export class FileJsonRecordStore<T> implements JsonRecordStore<T> {
  public constructor(private readonly path: string) {}

  public async list(): Promise<T[]> {
    return readJsonRecordsOrEmptyOnMissing<T>(this.path);
  }

  public async save(records: T[]): Promise<void> {
    await writeJsonRecordsAtomically(this.path, records);
  }
}
