import type { PolicyAuditStore, PolicyAuditRecord } from "./contracts.js";
import { SerialQueue } from "../shared/serial-queue.js";

export class PolicyAuditService {
  private readonly queue = new SerialQueue();

  public constructor(private readonly store: PolicyAuditStore) {}

  public async record(record: PolicyAuditRecord): Promise<void> {
    await this.queue.run(() => this.store.append(record));
  }
}
