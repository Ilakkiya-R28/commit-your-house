import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  DeviceAdapter,
  EntityState,
  StateChange,
} from "../adapters/types.js";
import { Batcher } from "./batcher.js";
import { formatInitialSnapshotMessage, formatMessage } from "./message.js";
import { entityIdToPath } from "./paths.js";
import { CommitQueue } from "./queue.js";
import * as readApi from "./read-api.js";
import { RuntimeRepo } from "./repo.js";
import { DEFAULT_VOLATILE_ATTRIBUTES, serializeEntity } from "./serializer.js";
import type {
  Batch,
  CommitEngine,
  CommitEngineOptions,
  DiffEntry,
  LogEntry,
} from "./types.js";

export type {
  Batch,
  CommitEngine,
  CommitEngineOptions,
  DiffEntry,
  LogEntry,
} from "./types.js";

const DEFAULT_BATCH_WINDOW_MS = 500;
const MIN_BATCH_WINDOW_MS = 1;
const MAX_BATCH_WINDOW_MS = 60_000;

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Splits "subject\n\ntrailers" into its two parts. */
function splitMessage(message: string): { subject: string; body: string } {
  const idx = message.indexOf("\n\n");
  if (idx < 0) return { subject: message, body: "" };
  return { subject: message.slice(0, idx), body: message.slice(idx + 2) };
}

/** Writes via a temp file and rename so an existing file is never left partial. */
async function writeFileReplacing(
  absPath: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.tmp-${process.pid}`;
  try {
    await writeFile(tmp, text, "utf8");
    await rename(tmp, absPath);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

export function createCommitEngine(
  adapter: DeviceAdapter,
  options: CommitEngineOptions,
): CommitEngine {
  const windowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
  if (
    typeof windowMs !== "number" ||
    !Number.isInteger(windowMs) ||
    windowMs < MIN_BATCH_WINDOW_MS ||
    windowMs > MAX_BATCH_WINDOW_MS
  ) {
    throw new RangeError(
      `batchWindowMs must be an integer from ${MIN_BATCH_WINDOW_MS} to ${MAX_BATCH_WINDOW_MS}, got ${String(windowMs)}`,
    );
  }

  const dataDir = options.dataDir ?? process.env.DATA_DIR;
  if (typeof dataDir !== "string" || dataDir === "") {
    throw new Error("dataDir is required (option or DATA_DIR)");
  }
  const volatile = options.volatileAttributes
    ? [...options.volatileAttributes]
    : [...DEFAULT_VOLATILE_ATTRIBUTES];
  const haToken = options.haToken ?? process.env.HA_TOKEN;

  const repo = new RuntimeRepo(join(dataDir, "house-repo"));
  const queue = new CommitQueue();
  let batcher: Batcher | null = null;
  let running = false;

  /**
   * Writes the entity files for the given states. Invalid ids are skipped with
   * a warning. With `strict`, a write failure throws; otherwise it is logged.
   */
  async function writeEntities(
    states: EntityState[],
    strict: boolean,
  ): Promise<void> {
    for (const state of states) {
      const rel = entityIdToPath(state.entityId);
      if (rel === null) {
        console.warn(
          `commit-engine: skipping invalid entityId ${String(state.entityId)}`,
        );
        continue;
      }
      try {
        const text = serializeEntity(state, volatile, haToken);
        await writeFileReplacing(join(repo.repoPath, rel), text);
      } catch (err) {
        if (strict) {
          throw new Error(
            `write ${state.entityId}: ${describe(err)}`,
          );
        }
        console.error(
          `commit-engine: failed to write ${state.entityId}: ${describe(err)}`,
        );
      }
    }
  }

  async function initialSnapshot(): Promise<void> {
    if (await repo.hasCommits()) return;
    try {
      const states = await adapter.getAllStates();
      await writeEntities(states, true);
    } catch (err) {
      const msg = describe(err);
      throw new Error(
        msg.startsWith("initial snapshot") ? msg : `initial snapshot: ${msg}`,
      );
    }
    // commitBatch reports its own failures as `initial snapshot: ...`.
    const { subject, body } = splitMessage(formatInitialSnapshotMessage());
    await repo.commitBatch(subject, body, undefined, { allowEmpty: true });
  }

  async function processBatch(batch: Batch): Promise<void> {
    const changes = batch.changes;
    if (changes.length === 0) return;

    const lastByEntity = new Map<string, StateChange>();
    for (const c of changes) lastByEntity.set(c.entityId, c);
    await writeEntities(
      [...lastByEntity.values()].map((c) => c.newState),
      false,
    );

    const message = formatMessage(changes, haToken);
    const { subject, body } = splitMessage(message);
    await repo.commitBatch(subject, body, changes[changes.length - 1]!.at);
  }

  function handleBatch(batch: Batch): void {
    queue
      .enqueue(() => processBatch(batch))
      .catch((err: unknown) => {
        const first = batch.changes[0]?.entityId ?? "?";
        const last = batch.changes[batch.changes.length - 1]?.entityId ?? "?";
        console.error(
          `commit-engine: discarding failed batch (${first}..${last}, ${batch.changes.length} changes): ${describe(err)}`,
        );
      });
  }

  return {
    async start(): Promise<void> {
      if (running) return;
      await repo.ensureInitialized();
      await initialSnapshot();

      const b = new Batcher(windowMs, handleBatch);
      batcher = b;
      running = true;
      adapter.onChange((change) => {
        if (!running || batcher !== b) return;
        b.add(change);
      });
    },

    async stop(): Promise<void> {
      running = false;
      const b = batcher;
      batcher = null;
      b?.flush();
      await queue.drain();
    },

    async flush(): Promise<void> {
      batcher?.flush();
      await queue.drain();
    },

    getLog(limit: number): Promise<LogEntry[]> {
      return readApi.getLog(repo.git, limit);
    },

    readStateAt(sha: string): Promise<EntityState[]> {
      return readApi.readStateAt(repo.git, sha);
    },

    diffStates(shaA: string, shaB: string): Promise<DiffEntry[]> {
      return readApi.diffStates(repo.git, shaA, shaB);
    },
  };
}
