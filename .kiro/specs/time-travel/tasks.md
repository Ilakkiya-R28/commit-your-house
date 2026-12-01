# Implementation Plan: time-travel

## Overview

Implement `daemon/safety/` and `daemon/time-travel/` in TypeScript as small modules (safety policy, plan construction, tag naming) wired together by `createTimeTravel` in `daemon/time-travel/index.ts`, plus a small `flush()` addition to the existing `daemon/commit-engine/`. Pure modules (safety, plan, tags) come first, then the `flush()` addition, then the `createTimeTravel` wiring, then end-to-end and property tests, then the forbidden-operations scan extension. `simple-git`, `vitest` and `fast-check` are already in `daemon/package.json`. Tests live in `daemon/tests/` and run against the Simulator_Adapter with temp directories, reusing the `withTempDir` helper.

## Tasks

- [x] 1. Implement the safety policy module
  - [x] 1.1 Implement `daemon/safety/index.ts`
    - `SafetyPolicyOptions`, `SafetyPolicy`, `createSafetyPolicy(options)`
    - `isProtected(entityId)`: domain membership in default (`lock`, `alarm_control_panel`, `cover`) plus `protectedDomains`, or exact membership in `protectedEntityList`
    - `reasonFor(entityId, kind)`: friendly templated sentence for `"protected"` (per-domain phrase table with generic fallback) and for `"unsupported"`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.6, 2.7_

  - [x] 1.2 Write property test for protected-domain/entity classification
    - **Property 2: Protected entities are never auto-applied** (the `isProtected`/`reasonFor` half)
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4**

  - [x] 1.3 Write unit tests for `daemon/safety/index.ts`
    - Default protected domains, additive custom `protectedDomains`/`protectedEntityList`, exact `reasonFor` string for `lock.front_door`, generic fallback for an entity only in `protectedEntityList`, non-empty `"unsupported"` reason
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.6, 2.7_

- [x] 2. Implement plan construction and tag naming
  - [x] 2.1 Implement `daemon/time-travel/types.ts`
    - `PlanStatus`, `PlanAction`, `RewindPlan` (with `__brand`), `ActionResult`, `RewindResult`, `Scene`, `TimeTravelOptions`
    - _Requirements: 1.1, 3.8, 3.9, 3.12, 4.5_

  - [x] 2.2 Implement `daemon/time-travel/plan.ts`
    - `classifyAction(entityId, from, to, safety)`: `unsupported` when either side is null, else `needs_approval` when protected, else `will_apply`
    - `buildPlan(entries, safety)`: maps `diffStates`-shaped entries to `PlanAction`s, omits entityIds equal under Entity_Equality, sorts ascending by `entityId`
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.10, 2.5, 2.8_

  - [x] 2.3 Write property test for plan construction
    - **Property 1: Plan construction matches diff shape**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.7**

  - [x] 2.4 Write property test for the safety invariant on classification
    - **Property 2: Protected entities are never auto-applied** (the `classifyAction` half)
    - **Validates: Requirements 1.6, 2.5, 2.6, 2.8**

  - [x] 2.5 Write unit tests for `plan.ts`
    - Exact `classifyAction` output for each of the four status outcomes, `buildPlan` sorting on a fixed unsorted input, `targetSha === headSha` yields an empty plan
    - _Requirements: 1.3, 1.7, 1.10_

  - [x] 2.6 Implement `daemon/time-travel/tags.ts`
    - `rewindTagBase(targetSha, now)`, `sceneTagName(name)`, `SCENE_NAME_PATTERN`, `uniqueTagName(base, exists)`
    - _Requirements: 3.8, 3.10, 4.1, 4.2_

  - [x] 2.7 Write property test for tag name collision resolution
    - **Property 10: Tag name collisions resolve deterministically**
    - **Validates: Requirements 3.10**

  - [x] 2.8 Write property test for scene name and sha validation
    - **Property 9: Scene naming and sha validation reject invalid input** (the name-pattern half, in-memory)
    - **Validates: Requirements 4.2**

  - [x] 2.9 Write unit tests for `tags.ts`
    - Exact `rewindTagBase` format for a fixed sha/date, representative accepted/rejected `SCENE_NAME_PATTERN` strings, exact `uniqueTagName` suffix sequence for a fixed existing-name set
    - _Requirements: 3.8, 3.10, 4.1, 4.2_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Add `flush()` to the commit engine
  - [x] 4.1 Add `flush()` to `CommitEngine`
    - Add `flush(): Promise<void>` to `daemon/commit-engine/types.ts`
    - Implement in `daemon/commit-engine/index.ts`: call the current batcher's `flush()` then `queue.drain()`, without clearing `running`/`batcher`, so the engine keeps accepting changes afterward; a no-op when nothing is pending
    - _Requirements: 6.4, 6.5_

  - [x] 4.2 Write property test for `flush()`
    - **Property 12: flush() commits pending changes without stopping the engine**
    - **Validates: Requirements 6.4, 6.5**

  - [x] 4.3 Write unit test for `flush()` with nothing pending
    - Asserts no commit is created and the commit count is unchanged
    - _Requirements: 6.5_

- [x] 5. Implement `createTimeTravel` planning and scenes
  - [x] 5.1 Implement `planRewind` and `planScene` in `daemon/time-travel/index.ts`
    - `planRewind(targetSha)`: resolve HEAD via `getLog(1)`, validate `targetSha` via the Read_API's existing sha checks, call `diffStates(targetSha, headSha)`, run `buildPlan`, attach `headSha`/`targetSha`/`__brand`
    - `planScene(name)`: resolve the scene's sha via the git tag and delegate to `planRewind`
    - `listScenes()`: list `scene/` tags via `git tag --list "scene/*"` plus `git log -1 --format=...` per tag, sorted ascending by name, `[]` when none exist
    - `saveScene(name, sha)`: validate `SCENE_NAME_PATTERN` and the sha via the same checks as `planRewind`, reject if the tag already exists, otherwise `git tag scene/<name> <sha>`
    - _Requirements: 1.1, 1.8, 1.9, 1.10, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

  - [x] 5.2 Write property test for the read-only scope of `planRewind`
    - **Property 3: planRewind and applyRewind are read/write-scoped as declared** (the `planRewind` half)
    - **Validates: Requirements 1.8**

  - [x] 5.3 Write property test for the scene save/list round-trip
    - **Property 8: Scene save/list round-trip**
    - **Validates: Requirements 4.1, 4.4, 4.5, 4.10**

  - [x] 5.4 Write property test for scene sha validation
    - **Property 9: Scene naming and sha validation reject invalid input** (the sha half, git-backed)
    - **Validates: Requirements 1.9, 4.3**

  - [x] 5.5 Write property test for planScene/planRewind equivalence
    - **Property 11: planScene is equivalent to planRewind on the scene's sha**
    - **Validates: Requirements 4.7, 4.9**

  - [x] 5.6 Write unit tests for planning and scenes
    - `planRewind` with an invalid/unknown sha rejects naming the sha, `targetSha === headSha` yields an empty plan, `listScenes()` is `[]` on a fresh repo, `planScene` with an unknown name rejects naming the name
    - _Requirements: 1.9, 1.10, 4.6, 4.8_

- [-] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 7. Implement `applyRewind` and wire `createTimeTravel`
  - [ ] 7.1 Implement `applyRewind` in `daemon/time-travel/index.ts`
    - Validate the `__brand` marker and that current HEAD (via `commitEngine.getLog(1)`) still equals `plan.headSha`, rejecting before any `applyState` call otherwise
    - For each `PlanAction` in order, recompute status via `classifyAction`/approvals and call `adapter.applyState(entityId, to)` when `will_apply` or approved `needs_approval`; catch rejections into `ActionResult { outcome: "failed", error }`; record `"skipped"` otherwise; continue past failures
    - After the loop, call `commitEngine.flush()`, compare new HEAD to `plan.headSha`, and when different create the `Rewind_Tag` via `uniqueTagName` and return its name, otherwise return `tag: null`
    - _Requirements: 2.9, 3.1, 3.2, 3.3, 3.4, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16_

  - [ ] 7.2 Wire `createTimeTravel(adapter, commitEngine, git, options)` in `daemon/time-travel/index.ts`
    - Constructs a `SafetyPolicy` from `options` and exposes `planRewind`, `applyRewind`, `saveScene`, `listScenes`, `planScene`
    - _Requirements: 1.1, 3.1_

  - [ ]* 7.3 Write property test for applied calls and results
    - **Property 4: Applied calls and results match plan status exactly**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.11, 3.12**

  - [ ]* 7.4 Write property test for the write-scope of `applyRewind`
    - **Property 3: planRewind and applyRewind are read/write-scoped as declared** (the `applyRewind`/protected-entity half)
    - **Validates: Requirements 2.9, 3.4**

  - [ ]* 7.5 Write property test for stale plan rejection
    - **Property 6: Stale plans are rejected**
    - **Validates: Requirements 3.16**

  - [ ] 7.6 Write unit tests for `applyRewind`
    - Hand-built non-`RewindPlan` object is rejected with zero `applyState` calls, zero-change plan returns `tag: null`, end-to-end apply through the Simulator_Adapter produces a `Cause: ghost` commit visible via `getLog` and a matching `Rewind_Tag`
    - _Requirements: 3.6, 3.7, 3.8, 3.9, 3.15_

- [ ] 8. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 9. Round-trip, history and forbidden-operations tests
  - [ ] 9.1 Write property test for rewind round-trip and idempotence
    - **Property 7: Rewind round-trip and idempotence**
    - **Validates: Requirements 3.17, 3.18**

  - [ ] 9.2 Write property test for history growth and ancestor-chain preservation
    - **Property 5: History only grows and stays an ancestor chain**
    - Auto-approve all `needs_approval` actions when generating `applyRewind` calls to keep the sequence deterministic
    - **Validates: Requirements 3.6, 3.13, 3.14**

  - [ ] 9.3 Extend the forbidden-operations source scan
    - Update `daemon/tests/forbidden-operations.test.ts` to also scan `daemon/time-travel` and `daemon/safety` for `reset`, `rebase`, `amend`, `force`, `push` (case-insensitive substrings), failing with the file, line and matched text
    - Keep comments and identifiers in `daemon/time-travel` and `daemon/safety` free of these words so the scan passes
    - _Requirements: 6.1, 6.2, 6.3_

- [ ] 10. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Property tests validate the universal properties in the design; unit tests cover exact examples and edge cases
- Git-backed property tests use at most 8 runs, sequences of at most 6 events, real timers and one shared repo per test, matching the commit-engine convention in `daemon/tests/history.property.test.ts`; in-memory property tests use at least 100 runs
- Run tests with `vitest run` from `daemon/`

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "4.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "2.6", "4.2", "4.3"] },
    { "id": 2, "tasks": ["2.3", "2.4", "2.5", "2.7", "2.8", "2.9"] },
    { "id": 3, "tasks": ["5.1"] },
    { "id": 4, "tasks": ["5.2", "5.3", "5.4", "5.5", "5.6"] },
    { "id": 5, "tasks": ["7.1"] },
    { "id": 6, "tasks": ["7.2"] },
    { "id": 7, "tasks": ["7.3", "7.4", "7.5", "7.6"] },
    { "id": 8, "tasks": ["9.1", "9.2", "9.3"] }
  ]
}
```
