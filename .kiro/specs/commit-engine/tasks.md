# Implementation Plan: commit-engine

## Overview

Implement `daemon/commit-engine/` in TypeScript as small modules (paths/serializer, message, batcher, queue, repo, read-api) wired together by `createCommitEngine` in `index.ts`. Pure modules come first, then repo and read API, then wiring, then engine-level property tests and the safety scan. `simple-git`, `vitest` and `fast-check` are already in `daemon/package.json`. Tests live in `daemon/tests/` and run against the Simulator_Adapter with temp directories.

## Tasks

- [x] 1. Set up module skeleton and test helpers
  - [x] 1.1 Create shared types and temp-dir test helper
    - Add `daemon/commit-engine/types.ts` with `CommitEngineOptions`, `CommitEngine`, `LogEntry`, `DiffEntry`, `Batch` (reusing `EntityState`/`StateChange` from `daemon/adapters/types.ts`)
    - Add `daemon/tests/helpers/tmp.ts` with a `withTempDir` helper that always deletes the directory in `finally`
    - Confirm `simple-git`, `vitest`, `fast-check` resolve (already listed in `daemon/package.json`)
    - _Requirements: 7.1, 7.8_

- [x] 2. Implement paths and canonical serializer
  - [x] 2.1 Implement `paths.ts` and `serializer.ts`
    - `entityIdToPath` validating `^[a-z0-9_]+\.[a-z0-9_]+$` (each part 1 to 255 chars), returning null when invalid
    - `stripVolatile`, `serializeEntity` (sorted keys at all levels, 2-space indent, LF, one trailing newline, keys exactly `entityId`/`state`/`attributes`), `parseEntityFile`
    - Replace attribute values exactly equal to a non-empty `HA_TOKEN` with `[redacted]`; skip when token unset or empty
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.8, 6.3, 6.4, 6.5_

  - [x] 2.2 Write property test for serialization round-trip
    - **Property 1: Serialization round-trip**
    - **Validates: Requirements 2.6, 2.7**

  - [x] 2.3 Write property test for serialization determinism
    - **Property 2: Serialization determinism**
    - **Validates: Requirements 2.6**

  - [x] 2.4 Write property test for HA_TOKEN redaction
    - **Property 8: HA_TOKEN redaction**
    - **Validates: Requirements 6.3, 6.4, 6.5**

  - [x] 2.5 Write unit tests for paths and serializer
    - Exact output for a fixed nested input, default and custom and empty volatile list, invalid entity ids
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.8, 7.2_

- [x] 3. Implement message formatter
  - [x] 3.1 Implement `message.ts`
    - `formatMessage` with single-entity, multi-entity and 5-entity truncation subjects (`+<k> more`)
    - Trailers in order `Cause`, `Room` (optional), `At` (last change's `at`, `YYYY-MM-DDTHH:mm:ss.sssZ`)
    - Cause resolution: all ghost, single non-ghost cause, otherwise mixed
    - `formatInitialSnapshotMessage` (`Initial snapshot` + `Cause: automation`)
    - Substring-redact the final message with `redact()` from `daemon/adapters/shared/redact.ts` when `HA_TOKEN` is set
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 6.4_

  - [x] 3.2 Write unit tests for the message formatter
    - Exact expected messages for each subject form, cause form, Room present/absent, null `oldState` (`none`), initial snapshot
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 7.2_

- [x] 4. Implement batcher and commit queue
  - [x] 4.1 Implement `batcher.ts`
    - Window starts at first `push`, later pushes append without restarting the timer, `flush()` closes immediately
    - Use `setTimeout`/`clearTimeout` so fake timers work
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [x] 4.2 Implement `queue.ts`
    - Serialized FIFO `enqueue` and `drain`; a rejected task does not block later tasks
    - _Requirements: 3.8, 3.10_

  - [x] 4.3 Write unit tests for batcher (fake timers) and queue
    - Window open/append/close, flush, enqueue ordering, rejection isolation, drain
    - _Requirements: 3.1, 3.2, 3.3, 3.8, 3.10, 7.2_

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement repo, read API and engine wiring
  - [x] 6.1 Implement `repo.ts`
    - `RuntimeRepo.ensureInitialized` (mkdir DATA_DIR recursive, `git init`, local identity `Commit Your House <house@localhost>`), `hasCommits`
    - `commitBatch`: stage `house/`, skip when nothing is staged, commit with fixed author/committer via env overrides, allow empty initial commit
    - Errors name the failed step: `create DATA_DIR`, `git init`, `initial snapshot`
    - Use only add/commit/log/show/diff style commands
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.8, 3.7, 6.1, 6.2_

  - [x] 6.2 Implement `read-api.ts`
    - `getLog(limit)`: `RangeError` for non-integer or outside 1 to 10,000 before touching the repo; empty list for no commits; entries `{ sha, message, cause, at }` newest first
    - `readStateAt(sha)`: read tree via `git ls-tree`/`git show`, sorted by `entityId`
    - `diffStates(a, b)`: added/removed/changed entries sorted by `entityId`; identical states omitted
    - Validate sha as 40 hex chars and existing; reject with `Error` including the sha
    - Read-only plumbing commands only
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 6.3 Implement `createCommitEngine` in `index.ts`
    - Validate `batchWindowMs` synchronously (integer 1 to 60,000, default 500)
    - `start()`: ensure repo, initial snapshot if zero commits (skip invalid ids with a warning), subscribe to `adapter.onChange`
    - Batch handling: last-write-wins per entity, serialize and write files (per-file write failure logged, existing file untouched), format message, commit through the queue; log and discard a failed batch
    - `stop()`: ignore later changes, flush the batcher, drain the queue, unsubscribe
    - Expose Read API methods
    - _Requirements: 1.6, 1.7, 1.8, 1.9, 2.8, 2.9, 3.3, 3.5, 3.6, 3.9, 3.10, 3.11, 6.2, 6.4_

  - [x] 6.4 Write unit tests for repo lifecycle and engine behavior
    - DATA_DIR creation, init, reuse with no new commit, initial snapshot (non-empty and empty), identity independent of global config, token redaction in file and message, invalid `batchWindowMs`, commit skipped on identical bytes, changes after `stop()` ignored
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 1.7, 1.9, 3.5, 3.7, 3.11, 6.4_

  - [x] 6.5 Write unit tests for the Read API
    - `getLog` range errors and ordering, `readStateAt` sorting and bad sha, `diffStates` add/remove/change shape, repo unchanged after calls
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6_

  - [x] 6.6 Write property test for diff identity
    - **Property 7: Diff identity**
    - **Validates: Requirements 5.7**

- [x] 7. Engine-level properties and safety scan
  - [x] 7.1 Write property tests for replay, commit count and cross-run determinism
    - **Property 3: Replay equivalence**
    - **Property 4: Commit count bound and non-empty diffs**
    - **Property 5: Cross-run determinism**
    - Generate 0 to 6 changes through the Simulator_Adapter with a 1 ms batch window and real timers (simple-git hangs under fake timers), at least 8 runs, temp dirs cleaned up
    - **Validates: Requirements 7.3, 7.4, 7.5, 3.7**

  - [x] 7.2 Write property test for history never shrinks
    - **Property 6: History never shrinks**
    - Interleave changes, flushes and Read_API calls and compare commit counts before and after each operation
    - **Validates: Requirements 7.6, 6.1**

  - [x] 7.3 Write the forbidden-operations source scan test
    - Scan `daemon/commit-engine/**/*.ts` for `reset`, `rebase`, `--amend`, `--force`, `--force-with-lease`, `push`; fail naming file and match
    - Keep comments and identifiers in source free of these words so the scan passes
    - _Requirements: 6.1, 6.6, 7.7_

- [x] 8. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Property tests validate the universal properties in the design; unit tests cover exact examples and edge cases
- Run tests with `vitest run` from `daemon/`

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "3.1", "4.1", "4.2"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "2.5", "3.2", "4.3", "6.1", "6.2"] },
    { "id": 3, "tasks": ["6.3"] },
    { "id": 4, "tasks": ["6.4", "6.5", "6.6", "7.1", "7.2", "7.3"] }
  ]
}
```
