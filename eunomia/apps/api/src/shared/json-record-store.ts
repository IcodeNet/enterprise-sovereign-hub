export interface JsonRecordStore<T> {
  list(): Promise<T[]>;
  save(records: T[]): Promise<void>;
}
