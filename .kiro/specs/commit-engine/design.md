# Design Document

## Overview

`commit-engine` is a single module, `daemon/commit-engine/index.ts`, exported as a factory function `createCommitEngine(adapter, options)` that returns a `CommitEngine` object. It subscribes to `StateChange` events from any `DeviceAdapter` (the simulator today, Home Assistant later), batches bursts of changes behind a short timer, serializes each entity to a canonical JSON file, and commits the batch to a dedicated git repo under `DATA_DIR` using `simple-git`. It also exposes a small read-only API (`getLog`, `readStateAt`, `diffStates`) for the time-travel and web UI features.

The whole thing is one process-internal component with no network calls and no persistent state beyond the git repo itself. It is designed to be built and tested in about half a day: one module, one in-memory queue, one git working tree, no database.

Scope boundaries:
- commit-engine does not talk to Home Assistant directly; it only consumes `DeviceAdapter.onChange` and `getAllStates()`.
- commit-engine does not serve HTTP; `daemon/api` will call into it.
- Rewind/time-travel write-back (`applyState`) is a consumer of the Read API, not part of this spec.

## Architecture

```mermaid
flowchart LR
    Adapter[DeviceAdapter<br/>onChange/getAllStates] -->|StateChange| Batcher
    Batcher -->|closed Batch| Queue[Commit Queue<br/>serialized FIFO]
    Queue --> Writer[Entity File Writer<br/>+ Serializer]
    Queue --> Formatter[Message Formatter]
    Writer --> Repo[(Runtime Repo<br/>DATA_DIR/house-repo)]
    Formatter --> Repo
    Repo --> ReadAPI[Read API<br/>getLog / readStateAt / diffStates]
```

Processing pipeline, per Batch:

1. **Batcher** accumulates `StateChange` events for `batchWindowMs` (default 500 ms) starting at the first event, then closes the Batch and hands it to the Commit Queue.
2. **Commit Queue** is a simple async FIFO (array + a running promise chain) guaranteeing only one git operation runs at a time, in enqueue order.
3. For each queued Batch, the engine:
   a. Reduces the Batch to one `newState` per `entityId` (last write wins).
   b. Runs the **Serializer** on each affected entity to produce canonical file text, applying redaction and Volatile_Attributes removal.
   c. Writes files via Node's `fs/promises`, skipping invalid `entityId`s (logged, not fatal).
   d. Stages and compares against `HEAD` using `git status`/`git diff --cached --quiet` semantics (or compare bytes before writing) to decide whether anything actually changed; if not, skips the commit.
   e. Builds the commit message with the **Message Formatter**.
   f. Commits via `simple-git`, with fixed author/committer identity.
5. `stop()` closes any open Batch, enqueues it, and waits for the queue to drain before resolving.

Startup sequence (`start()`):
1. Ensure `DATA_DIR` exists (`fs.mkdir(..., { recursive: true })`).
2. Ensure `DATA_DIR/house-repo` exists; if not, `git init` and configure local `user.name`/`user.email` in that repo's config (not global).
3. If the repo has zero commits, read `getAllStates()`, write Entity_Files for all valid entities, and create the `Initial snapshot` commit (even if empty).
4. Subscribe to `adapter.onChange`.

Any failure in steps 1–3 rejects the `start()` promise with an error naming the failed step, and no partial commit is left behind (steps 1–3 run before any commit is attempted; if the snapshot commit itself fails, the files written are left in the working tree but nothing is committed, so the repo still has zero commits and a later `start()` can retry cleanly).

## Components and Interfaces

All new code lives under `daemon/commit-engine/`. Suggested file split (kept flat, since this is a half-day feature):

```
daemon/commit-engine/
  index.ts          - createCommitEngine(), CommitEngine type, start/stop wiring
  batcher.ts        - Batch accumulation + window timer
  queue.ts          - serialized async FIFO (Commit Queue)
  serializer.ts     - canonical JSON encode/decode, Volatile_Attributes, entityId validation
  paths.ts          - entityId <-> Entity_File path mapping
  message.ts        - Message Formatter (subject + trailers)
  repo.ts           - Runtime_Repo lifecycle: init/reuse, commit, redact wiring
  read-api.ts       - getLog / readStateAt / diffStates
```

### `CommitEngine` (public interface, `index.ts`)

```typescript
export interface CommitEngineOptions {
  dataDir: string;                 // defaults to process.env.DATA_DIR
  batchWindowMs?: number;          // default 500, integer 1..60000
  volatileAttributes?: string[];   // default ["last_changed", "last_updated", "context"]
  haToken?: string;                // defaults to process.env.HA_TOKEN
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
  getLog(limit: number): Promise<LogEntry[]>;
  readStateAt(sha: string): Promise<EntityState[]>;
  diffStates(shaA: string, shaB: string): Promise<DiffEntry[]>;
}

export function createCommitEngine(
  adapter: DeviceAdapter,
  options: CommitEngineOptions,
): CommitEngine;
```

`CommitEngineOptions.batchWindowMs` validation happens synchronously in `createCommitEngine` (Requirement 3.5), so an invalid value throws before `start()` is even callable, satisfying "SHALL NOT start with the invalid value."

### Batcher (`batcher.ts`)

```typescript
export interface Batch {
  changes: StateChange[]; // arrival order, all entries
}

export class Batcher {
  constructor(windowMs: number, onBatchClosed: (b: Batch) => void) {}
  push(change: StateChange): void;   // opens a batch on first call
  flush(): void;                     // closes the open batch now, if any (used by stop())
}
```

Internally: on `push`, if no batch is open, start a `setTimeout(windowMs)` and open a new batch; append the change. On timeout or `flush()`, clear the timer, call `onBatchClosed`, and clear the open batch. Uses `setTimeout`/`clearTimeout` directly so Vitest fake timers work (Requirement 7.2).

### Commit Queue (`queue.ts`)

```typescript
export class CommitQueue {
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  drain(): Promise<void>; // resolves once all currently queued + in-flight tasks finish
}
```

Implemented as `private tail: Promise<unknown> = Promise.resolve()`; `enqueue` does `this.tail = this.tail.then(task, task).catch(() => {})`-style chaining that preserves order and never lets one task's rejection stop later tasks, while still surfacing that task's own rejection to its caller.

### Serializer (`serializer.ts`, `paths.ts`)

```typescript
export function entityIdToPath(entityId: string): string | null; // null if invalid pattern
export function stripVolatile(attrs: Record<string, unknown>, volatile: string[]): Record<string, unknown>;
export function serializeEntity(e: EntityState, volatile: string[]): string; // canonical JSON text
export function parseEntityFile(text: string): EntityState;
```

Canonical JSON: recursively sort object keys by Unicode code point, keep array order, `JSON.stringify`-equivalent output built manually (or via a stable-stringify routine) with 2-space indent, LF line endings, one trailing `\n`. Top-level keys are exactly `entityId`, `state`, `attributes`.

`entityIdToPath` validates `^[a-z0-9_]+\.[a-z0-9_]+$` and splits on the first `.`.

### Redaction

Reuses existing `daemon/adapters/shared/redact.ts` (`redact(text, token)`), applied to:
- Each top-level attribute **value** that is a string and equals `HA_TOKEN` exactly, replaced with the literal `[redacted]` (Requirement 6.4 asks for exact-value replacement, not substring redaction, so this uses a direct equality check rather than `redact()`'s substring behavior — see Design Decision below).
- The composed commit message subject/trailers, as a substring redaction via `redact(text, haToken)`, to catch the token if it leaks into any entity's `state` string.

Skipped entirely when `HA_TOKEN` is unset or `""` (Requirement 6.5).

**Design decision:** `redact()` already exists for substring masking, but Requirement 6.4 requires the literal string `[redacted]` for exact attribute-value matches, not `***`. commit-engine therefore does its own equality-based replacement for attribute values, and only falls back to `redact()` for the belt-and-suspenders substring pass over commit message text.

### Message Formatter (`message.ts`)

```typescript
export function formatMessage(changes: StateChange[], haToken?: string): string;
export function formatInitialSnapshotMessage(): string; // "Initial snapshot" + "Cause: automation"
```

Builds the subject (single-entity / N-change / truncated-to-5 forms), then one blank line, then trailers `Cause`, `Room` (optional), `At`, each on its own line, per Requirement 4.

### Repo (`repo.ts`)

Wraps `simple-git`:

```typescript
export class RuntimeRepo {
  constructor(repoPath: string) {}
  async ensureInitialized(): Promise<{ created: boolean }>;
  async hasCommits(): Promise<boolean>;
  async commitBatch(subject: string, trailerBody: string, authorDate?: string): Promise<string | null>; // null => skipped, no-op commit
  async log(limit: number): Promise<LogEntry[]>;
  async readTreeAt(sha: string): Promise<EntityState[]>;
  async diff(shaA: string, shaB: string): Promise<DiffEntry[]>;
}
```

`commitBatch` stages all of `house/`, checks `git diff --cached --quiet` (or equivalent status check) to detect "nothing changed," and if something changed, commits with explicit `--author` and env overrides for committer (`GIT_COMMITTER_NAME`/`EMAIL`, `GIT_AUTHOR_NAME`/`EMAIL`), ignoring any global git config. It never calls `reset`, `rebase`, `commit --amend`, or `push` (Requirement 6.1, 6.6) — this is enforced both by code review and by the source-scan test in Requirement 7.7.

`readTreeAt(sha)` uses `git show <sha>:house` listing + `git show <sha>:<path>` (or `git archive`) to read file contents without touching the working tree, satisfying the "byte-for-byte unchanged" Read API requirement (5.6) — the working tree and index are never touched by these read operations, only plumbing read commands against the object database.

## Data Models

Reuses `EntityState` and `StateChange` from `daemon/adapters/types.ts` unchanged. New types introduced by this feature (`CommitEngineOptions`, `LogEntry`, `DiffEntry`, `Batch`) are shown above under Components and Interfaces; they are plain data shapes with no behavior.

Entity_File on disk (`house/<domain>/<object_id>.json`):

```json
{
  "attributes": { "brightness": 80 },
  "entityId": "light.attic",
  "state": "on"
}
```

(Keys shown here in sorted order to illustrate the canonical form; `attributes` nested keys are sorted the same way.)

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Serialization round-trip

For any `EntityState` and any Volatile_Attributes list, parsing the text produced by `serializeEntity` SHALL yield an object deeply equal to the original `EntityState` with the configured Volatile_Attributes removed from `attributes`.

**Validates: Requirements 2.6, 2.7**

### Property 2: Serialization determinism

For any `EntityState` and any Volatile_Attributes list, calling `serializeEntity` twice on the same input SHALL produce byte-identical output strings.

**Validates: Requirements 2.6**

### Property 3: Replay equivalence (history matches final adapter state)

For any generated sequence of 0 to 50 `StateChange` events driven through the Simulator_Adapter, after the engine processes all of them and the Batch_Window drains, `readStateAt(HEAD)` SHALL equal the Simulator_Adapter's final `getAllStates()` result with each entity's Volatile_Attributes removed.

**Validates: Requirements 7.3**

### Property 4: Commit count bound and non-empty diffs

For any generated sequence of 0 to 50 `StateChange` events, the number of commits made after the initial snapshot SHALL be less than or equal to the number of Batches formed from that sequence, and every one of those commits SHALL have a non-empty diff against its parent.

**Validates: Requirements 3.7, 7.4**

### Property 5: Cross-run determinism

For any generated sequence of 0 to 50 `StateChange` events, replayed independently through two fresh engine instances on two fresh repos, the Entity_File contents at each run's final commit SHALL be byte-identical to each other.

**Validates: Requirements 7.5**

### Property 6: History never shrinks

For any generated sequence of 0 to 50 operations (StateChange events, explicit batch flushes, and Read_API calls interleaved), the commit count immediately after each operation SHALL be greater than or equal to the commit count immediately before it.

**Validates: Requirements 7.6, 6.1**

### Property 7: Diff identity

For all commits `a` in the Runtime_Repo, `diffStates(a, a)` SHALL return an empty list.

**Validates: Requirements 5.7**

### Property 8: HA_TOKEN redaction

For any entity attribute map containing a string value equal to a non-empty `HA_TOKEN`, serializing that entity SHALL replace every such value with the literal text `[redacted]`, and SHALL leave all other attribute values and the `entityId`/`state` fields unchanged.

**Validates: Requirements 6.3, 6.4, 6.5**

## Error Handling

| Failure | Behavior |
|---|---|
| `mkdir(DATA_DIR)` fails | `start()` rejects with `Error("create DATA_DIR: " + cause)`. No repo touched. |
| `git init` fails | `start()` rejects with `Error("git init: " + cause)`. |
| `getAllStates()` rejects, an Entity_File write fails, or the initial commit fails | `start()` rejects with `Error("initial snapshot: " + cause)`; no `Initial snapshot` commit exists afterward (checked by not having staged/committed when the failure occurred before the commit call; any partial files written are harmless since no commit referenced them and a retry overwrites them). |
| Invalid `entityId` during any write (initial snapshot or batch) | Skip that entity, log one warning containing the `entityId`, continue with the rest. Not fatal. |
| Entity_File write fails for one entity mid-batch | Leave the existing file at that path unchanged, log one error with `entityId` and reason, continue with remaining entities in the batch. |
| Batch produces no byte changes vs `HEAD` | Skip commit silently (not an error). |
| Commit itself fails (e.g., git process error) | Log an error identifying the batch (first/last `entityId`s or timestamp), discard the batch, continue with the next queued batch. No retry. |
| `StateChange` arrives after `stop()` | Ignored; no new batch opened. |
| `getLog` called with non-integer or out-of-range `limit` | Reject with `RangeError`, before touching the repo. |
| `readStateAt`/`diffStates` called with a malformed or nonexistent sha | Reject with `Error` whose message includes the offending sha; no partial result returned. |
| Invalid `batchWindowMs` option | `createCommitEngine` throws synchronously; engine is never constructed usably. |

All logging goes through `console.warn`/`console.error` for this half-day scope; no structured logger is introduced.

## Testing Strategy

**Unit tests** (Vitest, fake timers where noted) — one example-based test per unit with a fixed input/expected output:
- `serializer.ts`: key sorting at nested levels, 2-space indent, LF + single trailing newline, Volatile_Attributes removal (default and custom list, including empty list = remove nothing), top-level key set is exactly `entityId`/`state`/`attributes`, invalid `entityId` patterns rejected.
- `paths.ts`: `entityId` to path mapping for valid and invalid ids.
- `batcher.ts` (fake timers): first event opens a window; events within the window are appended without restarting the timer; window close triggers exactly one batch; `flush()` closes an open batch immediately; events after `stop()`-equivalent shutdown are ignored.
- `queue.ts`: tasks run strictly in enqueue order; a rejecting task doesn't block later tasks; `drain()` waits for in-flight work.
- `message.ts`: single-entity subject format, multi-entity format, >5-entity truncation with `+<k> more`, trailer order and presence/absence of `Room`, `Cause` resolution (`user`/`automation`/`ghost`/`mixed`), `Initial snapshot` special case, `At` timestamp formatting.
- `repo.ts` / `index.ts` integration-ish unit tests against a real temp-dir git repo via the Simulator_Adapter: DATA_DIR creation, `git init` on first run, reuse (no new commit) on second run, initial snapshot with non-empty and empty `getAllStates()`, author/committer identity on a commit regardless of global git config, redaction of an `HA_TOKEN`-matching attribute value, `getLog` range validation, `readStateAt`/`diffStates` error on bad sha, `diffStates` result shape for add/remove/change.
- Forbidden-operations source scan: a test that greps `daemon/commit-engine/**/*.ts` for `reset`, `rebase`, `--amend`, `--force`, `--force-with-lease`, `push` and fails naming the offending file if found (Requirement 6.6, 7.7).

**Property tests** (`fast-check`, minimum 100 runs each for in-memory properties and minimum 8 runs each for git-backed properties (Properties 3 to 7), tagged with the design property they implement):

- **Feature: commit-engine, Property 1: serialization round-trip** — generate arbitrary `EntityState` (random `entityId`-shaped strings are not required here, only `state`/`attributes` shape matters) and arbitrary Volatile_Attributes subsets; assert `parseEntityFile(serializeEntity(e, v))` deep-equals `e` with `v` stripped from `attributes`.
- **Feature: commit-engine, Property 2: serialization determinism** — generate arbitrary `EntityState`; assert two calls to `serializeEntity` produce identical strings.
- **Feature: commit-engine, Property 3: replay equivalence** — generate 0–50 `StateChange`-shaped trigger calls against a fresh `SimulatorAdapter` and a fresh engine on a temp repo; after all batches drain, compare `readStateAt(HEAD)` to the adapter's final `getAllStates()` (volatile-stripped).
- **Feature: commit-engine, Property 4: commit count bound and non-empty diffs** — same generated sequences; track batch count vs. post-snapshot commit count, and assert every commit's diff against its parent is non-empty.
- **Feature: commit-engine, Property 5: cross-run determinism** — same generated sequence replayed through two independent fresh engines/repos; compare final Entity_File contents byte-for-byte.
- **Feature: commit-engine, Property 6: history never shrinks** — generated sequence of changes/flushes/read calls; snapshot commit count before and after each operation and assert non-decreasing.
- **Feature: commit-engine, Property 7: diff identity** — for a commit sha taken from a run's log, assert `diffStates(sha, sha)` is `[]`.
- **Feature: commit-engine, Property 8: HA_TOKEN redaction** — generate attribute maps with an injected value equal to a sample `HA_TOKEN`; assert the serialized text contains `[redacted]` in place of that value and the token string itself does not appear verbatim elsewhere.

All tests run against the Simulator_Adapter and `os.tmpdir()`-based temp directories, cleaned up in an `afterEach`/`finally` regardless of pass/fail, with no Docker or network dependency, matching Requirement 7.1 and 7.8. The full suite (unit + property, 100+ iterations for in-memory properties and 8+ for git-backed properties) is expected to run well under the 60-second budget in Requirement 7.9 given the small input sizes (≤50 events) and local-only git operations.
