import type { StateChange } from "../adapters/types.js";
import type { Batch } from "./types.js";

/**
 * Accumulates state changes into batches. The window opens on the first
 * change added to an empty batcher. Later changes are appended without
 * restarting the timer. When the window elapses, or on flush(), the batch
 * is closed and handed to the callback exactly once.
 */
export class Batcher {
  private readonly windowMs: number;
  private readonly onBatchClosed: (b: Batch) => void;
  private changes: StateChange[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(windowMs: number, onBatchClosed: (b: Batch) => void) {
    this.windowMs = windowMs;
    this.onBatchClosed = onBatchClosed;
  }

  add(change: StateChange): void {
    this.changes = [...this.changes, change];
    if (this.timer === null) {
      this.timer = setTimeout(() => this.close(), this.windowMs);
    }
  }

  /** Closes the open batch immediately. No-op when nothing is pending. */
  flush(): void {
    this.close();
  }

  private close(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.changes.length === 0) return;
    const batch: Batch = { changes: this.changes };
    this.changes = [];
    this.onBatchClosed(batch);
  }
}
