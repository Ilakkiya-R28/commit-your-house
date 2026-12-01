/**
 * Serialized async FIFO. Tasks run one at a time in enqueue order.
 * A task's rejection goes to its own caller only and never blocks later tasks.
 */
export class CommitQueue {
  /** Settles (never rejects) once every task enqueued so far has finished. */
  private tail: Promise<void> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => task());
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Resolves once all queued and in-flight tasks have finished. */
  async drain(): Promise<void> {
    let observed: Promise<void>;
    do {
      observed = this.tail;
      await observed;
    } while (observed !== this.tail);
  }
}
