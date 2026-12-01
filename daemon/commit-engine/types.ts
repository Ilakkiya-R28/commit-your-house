import type { EntityState, StateChange } from "../adapters/types.js";

export interface CommitEngineOptions {
  /** Defaults to process.env.DATA_DIR. */
  dataDir: string;
  /** Default 500, integer 1..60000. */
  batchWindowMs?: number;
  /** Default ["last_changed", "last_updated", "context"]. */
  volatileAttributes?: string[];
  /** Defaults to process.env.HA_TOKEN. */
  haToken?: string;
}

export interface LogEntry {
  sha: string;
  message: string;
  cause: "user" | "automation" | "ghost" | "mixed";
  at: string;
}

export interface DiffEntry {
  entityId: string;
  before: EntityState | null;
  after: EntityState | null;
}

export interface CommitEngine {
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Commits any pending batched changes and waits for queued commits to
   * finish. The engine keeps running and accepting changes afterwards.
   */
  flush(): Promise<void>;
  getLog(limit: number): Promise<LogEntry[]>;
  readStateAt(sha: string): Promise<EntityState[]>;
  diffStates(shaA: string, shaB: string): Promise<DiffEntry[]>;
}

export interface Batch {
  /** Arrival order, all entries. */
  changes: StateChange[];
}
