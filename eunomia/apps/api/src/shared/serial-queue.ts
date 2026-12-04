/**
 * Runs async operations one at a time, in the order they were submitted.
 *
 * The services that write JSON files (approvals, challenges, policy audit) use
 * this so two requests never read-modify-write the same file at once. A failed
 * operation rejects its own caller but does not block the ones behind it.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  public run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
