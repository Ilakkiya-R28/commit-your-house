# Design Document

## Overview

`time-travel` is two small modules that sit on top of the existing commit-engine Read_API and `DeviceAdapter`:

- `daemon/safety/` — a pure policy module answering "is this entity protected, and why" from a config.
- `daemon/time-travel/` — planning (`planRewind`), applying (`applyRewind`), and scenes (`saveScene`/`listScenes`/`planScene`), exported as a factory `createTimeTravel(adapter, commitEngine, repoGit, options)`.

A rewind never edits history. `planRewind` only reads through the Read_API. `applyRewind` calls `adapter.applyState` for approved actions, which the adapter reports back to the commit-engine as `cause: "ghost"`, producing one ordinary new commit labeled `Cause: ghost`. The existing `SimulatorAdapter.applyState` already behaves this way: it delegates to `trigger()` with cause `"ghost"`, while ordinary `trigger()` calls keep the default cause `"user"` (Requirement 3.6). No adapter change is needed. `applyRewind` then flushes the commit-engine and tags the new HEAD. Scenes are plain git tags (`scene/<name>`); a rewind tag is `rewind-<shortsha>-<timestamp>`. No git plumbing beyond tag creation and the read-only commands already used by `read-api.ts` is touched, so none of the Forbidden_Git_Operations (history rewriting or forced publishing) are ever issued.

This is scoped to about half a day: two flat modules, no new storage, reusing `read-api.ts`'s `SimpleGit` handle and the Simulator_Adapter for tests. The one change to the existing commit-engine is adding `flush()` (Requirement 6.4/6.5), a thin wrapper around the already-existing `Batcher.flush()` + `CommitQueue.drain()`.

## Architecture

```mermaid
flowchart LR
    UI[Caller: API / tests] -->|planRewind| TT[Time_Travel]
    UI -->|applyRewind| TT
    UI -->|saveScene / listScenes / planScene| TT
    TT -->|readStateAt, diffStates, getLog| ReadAPI[Commit_Engine Read_API]
    TT -->|isProtected, reasonFor| Safety[Safety_Policy]
    TT -->|applyState| Adapter[DeviceAdapter]
    Adapter -->|applyState emits StateChange cause=ghost| Engine[Commit_Engine]
    TT -->|flush| Engine
    TT -->|tag| Git[(Runtime_Repo tags)]
    Engine --> Repo[(Runtime_Repo)]
    ReadAPI --> Repo
    Git --> Repo
```

Planning flow (`planRewind`):

1. Resolve HEAD sha via `getLog(1)`.
2. Validate `targetSha` (40 hex chars, exists) by delegating to `readStateAt`/`diffStates`, which already throw a sha-naming error (Requirement 1.9 reuses this rather than duplicating validation).
3. Call `diffStates(targetSha, headSha)` to get `before` (target state) / `after` (HEAD state) per changed entity, plus call `readStateAt` on both shas to detect entities present in one but not the other (`diffStates` already reports `before: null`/`after: null` for additions/removals, which maps directly onto "exists at target but not HEAD" / "exists at HEAD but not target").
4. For each diff entry, build a `PlanAction` (see Data Models) and classify its status via `classifyAction` (pure function, shared with `applyRewind`'s defensive re-check in Requirement 2.9).
5. Sort by `entityId` and return the `RewindPlan`, which also carries `headSha` for the staleness check in `applyRewind` (Requirement 3.16).

Applying flow (`applyRewind`):

1. Verify the plan carries the internal `RewindPlan` marker (Requirement 3.15) and that current HEAD still equals `plan.headSha` (Requirement 3.16).
2. For each `PlanAction` in plan order, recompute its status defensively via `classifyAction` + `Approvals` (Requirement 2.9) and call `adapter.applyState(entityId, to)` when the recomputed status is `will_apply`, or `needs_approval` with the entityId present in `approvals`. Record the `ActionResult` for every action, in order, whether called or not; a rejected call is caught and recorded as `failed`, then the loop continues.
3. Await `commitEngine.flush()`.
4. Compare the new HEAD (via `getLog(1)`) to `plan.headSha`; if different, create the `Rewind_Tag` (collision-safe) on the new HEAD and return its name; otherwise return `tag: null`.

Scenes reuse `git tag` (lightweight tags, annotated-free) directly against the `SimpleGit` handle shared with the Read_API, and `listScenes`/`planScene` reuse `getLog`/`planRewind`.

## Components and Interfaces

```
daemon/safety/
  index.ts        - SafetyPolicy type, createSafetyPolicy(options), isProtected, reasonFor

daemon/time-travel/
  index.ts        - createTimeTravel(), TimeTravel type, wiring
  plan.ts         - classifyAction, buildPlan (pure, Read_API results in -> RewindPlan out)
  tags.ts         - rewindTagName, sceneTagName, uniqueTagName (pure naming + collision avoidance)
  types.ts        - RewindPlan, PlanAction, PlanStatus, RewindResult, ActionResult, Scene
```

### Source wording constraint (Requirement 6.2)

Every source file in `daemon/time-travel/` and `daemon/safety/` must contain none of the words `reset`, `rebase`, `amend`, `force` and `push`, in code or in comments, matched case-insensitively and as substrings. The substring match also rules out longer words that contain them (for example "enforce", "reinforce", "pushed"). Implementation and comments use "restore", "revert-to", "apply" or "guard" instead, and identifiers follow the same rule. The forbidden-operations scan test covers `daemon/commit-engine`, `daemon/time-travel` and `daemon/safety`, and its failure message names the file, line and matched text (Requirements 6.1, 6.3). This design document itself is not scanned.

### Simulator_Adapter ghost cause (Requirement 3.6)

`SimulatorAdapter.applyState(entityId, desired)` already calls `trigger(entityId, { state, attributes }, "ghost")`, so the StateChange it emits carries cause `"ghost"`. `trigger()` called directly keeps its default cause `"user"`. Time_Travel relies on this behavior and adds no cause handling of its own.

### Safety Policy (`daemon/safety/index.ts`)

```typescript
export interface SafetyPolicyOptions {
  /** Appended to the fixed default domains: lock, alarm_control_panel, cover. */
  protectedDomains?: string[];
  /** Default empty. */
  protectedEntityList?: string[];
}

export interface SafetyPolicy {
  isProtected(entityId: string): boolean;
  /** Non-empty friendly reason for a protected or unsupported action. */
  reasonFor(entityId: string, kind: "protected" | "unsupported"): string;
}

export function createSafetyPolicy(options?: SafetyPolicyOptions): SafetyPolicy;
```

`isProtected` splits `entityId` on the first `.` (reusing the same domain notion as `paths.ts`) and checks domain membership in `DEFAULT_PROTECTED_DOMAINS.concat(options.protectedDomains ?? [])`, or exact membership in `options.protectedEntityList ?? []`.

`reasonFor` builds a friendly sentence from the entity's object-id with underscores turned into spaces, e.g. `lock.front_door` → `"I won't unlock your front door for you."` for domain `lock`, with a small per-domain phrase table (`lock` → "unlock", `alarm_control_panel` → "change the alarm on", `cover` → "move", plus an entry for entries matched only via `protectedEntityList`, falling back to a generic "I won't touch your <name> for you."). For `"unsupported"`, the reason is `"<entityId> doesn't exist at one of those two points in time, so I can't move it."`.

### Plan construction (`daemon/time-travel/plan.ts`)

```typescript
export type PlanStatus = "will_apply" | "needs_approval" | "unsupported";

export interface PlanAction {
  entityId: string;
  from: EntityState | null;
  to: EntityState | null;
  status: PlanStatus;
  reason?: string;
}

/** Classifies one diff entry into a PlanAction. Pure; no I/O. */
export function classifyAction(
  entityId: string,
  from: EntityState | null,
  to: EntityState | null,
  safety: SafetyPolicy,
): PlanAction;

/** Builds a sorted PlanAction list from diffStates()-shaped entries. */
export function buildPlan(
  entries: Array<{ entityId: string; before: EntityState | null; after: EntityState | null }>,
  safety: SafetyPolicy,
): PlanAction[];
```

`classifyAction` rules, in order: `to === null || from === null` → `unsupported` with `safety.reasonFor(entityId, "unsupported")`; else `safety.isProtected(entityId)` → `needs_approval` with `safety.reasonFor(entityId, "protected")`; else `will_apply` with no `reason`. `diffStates(targetSha, headSha)`'s `before`/`after` map onto `to`/`from` respectively (its `before` is the first argument's state, i.e. the target; `after` is HEAD).

### Tag naming (`daemon/time-travel/tags.ts`)

```typescript
export function rewindTagBase(targetSha: string, now: Date): string; // rewind-<shortsha>-<timestamp>
export function sceneTagName(name: string): string;                  // scene/<name>
export const SCENE_NAME_PATTERN: RegExp;                              // ^[a-z0-9-]{1,64}$

/** Appends -2, -3, ... until `exists` returns false for the candidate. */
export async function uniqueTagName(
  base: string,
  exists: (candidate: string) => Promise<boolean>,
): Promise<string>;
```

`rewindTagBase` formats `now` as `YYYYMMDDTHHmmssSSSZ` in UTC and takes the first 7 characters of `targetSha`.

### `TimeTravel` (public interface, `daemon/time-travel/index.ts`)

```typescript
export interface RewindPlan {
  readonly targetSha: string;
  readonly headSha: string;
  readonly actions: PlanAction[];
  readonly __brand: "RewindPlan"; // Requirement 3.15: only planRewind/planScene produce this
}

export interface ActionResult {
  entityId: string;
  outcome: "applied" | "failed" | "skipped";
  error?: string;
}

export interface RewindResult {
  actions: ActionResult[];
  tag: string | null;
  sha: string;
}

export interface Scene {
  name: string;
  sha: string;
  date: string;
}

export interface TimeTravelOptions {
  protectedDomains?: string[];
  protectedEntityList?: string[];
}

export interface TimeTravel {
  planRewind(targetSha: string): Promise<RewindPlan>;
  applyRewind(plan: RewindPlan, approvals: string[]): Promise<RewindResult>;
  saveScene(name: string, sha: string): Promise<void>;
  listScenes(): Promise<Scene[]>;
  planScene(name: string): Promise<RewindPlan>;
}

export function createTimeTravel(
  adapter: DeviceAdapter,
  commitEngine: CommitEngine, // extended with flush(), see below
  git: SimpleGit,             // same handle shape as repo.ts's RuntimeRepo.git
  options?: TimeTravelOptions,
): TimeTravel;
```

`applyRewind` validates `plan.__brand === "RewindPlan"` (Requirement 3.15) and re-reads HEAD via `commitEngine.getLog(1)` to compare against `plan.headSha` (Requirement 3.16) before doing anything else.

### Commit_Engine extension: `flush()`

Added to the existing `CommitEngine` interface in `daemon/commit-engine/types.ts` and implemented in `daemon/commit-engine/index.ts`:

```typescript
export interface CommitEngine {
  // ...existing members...
  flush(): Promise<void>;
}
```

Implementation: `batcher?.flush(); await queue.drain();` — the same two calls `stop()` already makes, minus clearing `running`/`batcher`, so the engine keeps accepting new changes afterward (Requirement 6.4). When no batch is open and the queue is empty, both calls are no-ops and `flush()` resolves immediately without a commit (Requirement 6.5).

## Data Models

Reuses `EntityState` from `daemon/adapters/types.ts` and `LogEntry`/`DiffEntry`/`CommitEngine` from `daemon/commit-engine/types.ts` unchanged. New types (`PlanAction`, `PlanStatus`, `RewindPlan`, `ActionResult`, `RewindResult`, `Scene`, `SafetyPolicyOptions`, `TimeTravelOptions`) are shown above; all are plain data shapes with no behavior beyond the pure functions in `plan.ts`/`tags.ts`.

`RewindPlan.__brand` is a private nominal marker, not shown in the UI; it exists only so `applyRewind` can reject hand-built plan-shaped objects (Requirement 3.15) without a separate registry.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Plan construction matches diff shape

Several prework candidates about plan construction ("entities differing produce an action", "equal entities produce none", "asymmetric entities produce unsupported", "sorted by entityId") are facets of the same `classifyAction`/`buildPlan` function and are combined here.

For all generated pairs of entity-state maps (HEAD state and target state) over the same or overlapping sets of entityIds, `buildPlan` applied to their `diffStates`-shaped entries SHALL produce exactly one `PlanAction` per entityId that is either missing from one side or differs under Entity_Equality, SHALL produce no `PlanAction` for entityIds whose states are equal under Entity_Equality on both sides, SHALL set `to: null, status: "unsupported"` for entityIds present only at HEAD and `from: null, status: "unsupported"` for entityIds present only at the target, and SHALL return the resulting list sorted ascending by `entityId`.

**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.7**

### Property 2: Protected entities are never auto-applied

For all entityIds and all `SafetyPolicyOptions`, if `isProtected(entityId)` is true, THEN `classifyAction(entityId, from, to, safety)` with both `from` and `to` non-null SHALL never return `status: "will_apply"`, and SHALL return `status: "needs_approval"` with a non-empty `reason`.

**Validates: Requirements 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.8**

### Property 3: planRewind and applyRewind are read/write-scoped as declared

For any Runtime_Repo state and any valid `targetSha`, calling `planRewind(targetSha)` SHALL leave the Runtime_Repo's HEAD sha, tag set, and the adapter's current states unchanged; and for any plan, a `needs_approval` `PlanAction` passed to `applyRewind` with that `entityId` absent from `approvals`, or whose entity is protected regardless of a stale `will_apply` status recorded on the action, SHALL result in no `adapter.applyState` call for that `entityId`.

**Validates: Requirements 1.8, 2.9, 3.4**

### Property 4: Applied calls and results match plan status exactly

Combines the prework's "applyState called exactly for will_apply + approved needs_approval" with "one ActionResult per PlanAction in order", since both describe the same apply loop.

For any `RewindPlan` and any `approvals` list, the set of entityIds for which `adapter.applyState` is called SHALL equal exactly the set of entityIds whose recomputed status is `will_apply`, union the `needs_approval` entityIds present in `approvals`; `applyRewind` SHALL return exactly one `ActionResult` per `PlanAction`, in the same order, with `outcome: "applied"` for successful calls, `outcome: "failed"` with a non-empty `error` for rejected calls, and `outcome: "skipped"` for every other action; and a rejected call for one entityId SHALL NOT prevent calls or results for the remaining entityIds.

**Validates: Requirements 3.1, 3.2, 3.3, 3.11, 3.12**

### Property 5: History only grows and stays an ancestor chain

For any sequence of `planRewind`, `applyRewind`, `saveScene`, and `listScenes` operations against a shared Runtime_Repo, the commit count on HEAD after each operation SHALL be greater than or equal to the count before it, and every commit sha observed at any earlier point in the sequence SHALL remain an ancestor of HEAD after every later operation.

**Validates: Requirements 3.6, 3.13, 3.14**

### Property 6: Stale plans are rejected

For any `RewindPlan` and any sequence of one or more adapter state changes applied after the plan was created and before `applyRewind` is called, `applyRewind` SHALL reject with an error identifying the plan as stale and SHALL make no `adapter.applyState` call.

**Validates: Requirements 3.16**

### Property 7: Rewind round-trip and idempotence

Combines the round-trip and idempotence properties from Requirement 3, which share the same setup even though they check different outcomes.

For any two entity-state maps A and B sharing the same set of non-protected entityIds, committing A then B, planning and applying a rewind from B's commit back to A's commit SHALL leave the adapter's state equal to A under Entity_Equality; and re-planning a rewind to the same target commit immediately afterward SHALL return a `RewindPlan` containing no `will_apply` `PlanAction`.

**Validates: Requirements 3.17, 3.18**

### Property 8: Scene save/list round-trip

Combines the "save then list finds it" round-trip with the "listScenes sorted by name" invariant, since both are observations on the same `saveScene`/`listScenes` pair.

For any valid Scene_Name and any existing commit sha not already used by another scene of that name, calling `saveScene(name, sha)` and then `listScenes()` SHALL include exactly one entry `{ name, sha, date }` with that `name` and `sha`, and the full result of `listScenes()` SHALL be sorted ascending by `name`; and for any Scene_Name already saved, calling `saveScene` again with a different sha SHALL reject and SHALL leave `listScenes()` unchanged.

**Validates: Requirements 4.1, 4.4, 4.5, 4.10**

### Property 9: Scene naming and sha validation reject invalid input

For all strings that do not match `SCENE_NAME_PATTERN`, `saveScene` SHALL reject with an error containing that string and SHALL create no tag; and for all strings that are not 40 hexadecimal characters or do not name an existing commit, `saveScene` and `planRewind` SHALL reject with an error containing that string and SHALL create no tag and return no plan respectively.

**Validates: Requirements 1.9, 4.2, 4.3**

### Property 10: Tag name collisions resolve deterministically

For any base tag name and any set of already-existing tag names, `uniqueTagName(base, exists)` SHALL return a name not present in that set, equal to `base` when `base` is unused, or `base` suffixed with `-k` for the smallest integer `k >= 2` such that `base-k` is unused when `base` is already used.

**Validates: Requirements 3.10**

### Property 11: planScene is equivalent to planRewind on the scene's sha

For any saved Scene, `planScene(name)` SHALL return a `RewindPlan` whose `actions` and `targetSha` are identical to those returned by `planRewind(sha)` called with that Scene's `sha`.

**Validates: Requirements 4.7, 4.9**

### Property 12: flush() commits pending changes without stopping the engine

For any sequence of 0 to 6 adapter state changes followed by `commitEngine.flush()`, if the sequence contained at least one real state change, `flush()` SHALL resolve only after a corresponding commit exists on HEAD; if it contained no real state change, `flush()` SHALL resolve without creating a commit; and after `flush()` resolves, the engine SHALL still accept and commit further changes without a new `start()` call.

**Validates: Requirements 6.4, 6.5**

## Error Handling

| Failure | Behavior |
|---|---|
| `planRewind` called with a sha not 40 hex chars or not an existing commit | Reject with `Error` containing the sha (delegated to `readStateAt`'s existing validation); no plan returned. |
| `applyRewind` called with a plan object missing the `RewindPlan` brand | Reject with `Error("applyRewind requires a plan from planRewind")`; no `applyState` calls. |
| `applyRewind` called when current HEAD differs from `plan.headSha` | Reject with `Error` naming both shas and stating the plan is stale; no `applyState` calls. |
| `adapter.applyState` rejects for one entity during `applyRewind` | Catch, record `ActionResult { outcome: "failed", error }` for that entity, continue with remaining actions. |
| `commitEngine.flush()` rejects | Propagate the rejection from `applyRewind`; partial `ActionResult`s already computed are discarded with the rejection (nothing was tagged, no inconsistent `RewindResult` is returned). |
| Generated `Rewind_Tag` base name already exists | `uniqueTagName` appends `-2`, `-3`, ... until an unused name is found; `git tag` itself never overwrites. |
| `saveScene` called with an invalid `Scene_Name` | Reject with `Error` containing the name; no tag created. |
| `saveScene` called with a sha that is invalid or unknown | Reject with `Error` containing the sha; no tag created. |
| `saveScene` called with a name whose tag already exists | Reject with `Error` containing the name; existing tag untouched. |
| `planScene` called with an unknown scene name | Reject with `Error` containing the name. |
| `listScenes` called on a repo with no `scene/` tags | Resolve with `[]`. |

## Testing Strategy

**Unit tests** (Vitest):
- `safety/index.ts`: default protected domains (`lock`, `alarm_control_panel`, `cover`), custom `protectedDomains`/`protectedEntityList` additive to defaults, `reasonFor` exact templated string for `lock.front_door` and the generic fallback for an entity only in `protectedEntityList`.
- `plan.ts`: `classifyAction` exact-output examples for each of the four status outcomes; `buildPlan` sorting on a fixed unsorted input; `targetSha === headSha` yields an empty plan (Requirement 1.10).
- `tags.ts`: `rewindTagBase` exact format for a fixed sha/date; `SCENE_NAME_PATTERN` accepts/rejects representative strings; `uniqueTagName` exact suffix sequence for a fixed existing-name set.
- `index.ts` (time-travel) against the Simulator_Adapter and a real temp-dir repo: end-to-end apply that produces a `Cause: ghost` commit and a matching `Rewind_Tag` (Requirement 3.9 integration example); zero-change plan produces `tag: null`; a hand-built non-`RewindPlan` object is rejected; a plan reused after HEAD moved is rejected; `listScenes()` is `[]` on a fresh repo.
- `commit-engine` `flush()`: a no-op flush with nothing pending creates no commit (Requirement 6.5 example).
- Simulator_Adapter cause: a unit test calls `applyState` and `trigger()` on the Simulator_Adapter through the commit-engine and asserts via `getLog` that the `applyState` commit has `Cause: ghost` and the `trigger()` commit has `Cause: user` (Requirement 3.6). The git-backed end-to-end rewind example also asserts `Cause: ghost` through `getLog`.
- Forbidden-operations scan: extend the existing scan test to also walk `daemon/time-travel` and `daemon/safety`, matching `reset`, `rebase`, `amend`, `force` and `push` case-insensitively as substrings in code and comments, and failing with the file, line and matched text. Source and comments in those two directories must use words like "restore", "revert-to" or "apply" and avoid longer words that contain the forbidden substrings (see Source wording constraint).

**Property tests** (`fast-check`, minimum 100 runs for in-memory properties; properties that need a real git repo use at most 8 runs, sequences of at most 6 events, real timers, and one shared repo per test, matching the commit-engine convention in `history.property.test.ts`):

- **Feature: time-travel, Property 1: Plan construction matches diff shape** — in-memory, 100 runs. Generate two `Map<entityId, EntityState>` over a small shared entityId pool with partial overlap; build `diffStates`-shaped entries directly (no git needed, this is pure data) and assert `buildPlan`'s output against the rules.
- **Feature: time-travel, Property 2: Protected entities are never auto-applied** — in-memory, 100 runs. Generate entityIds, optional custom protected config, and arbitrary non-null `from`/`to` state pairs; assert the invariant on `classifyAction`.
- **Feature: time-travel, Property 3: planRewind and applyRewind are read/write-scoped as declared** — git-backed, 8 runs, ≤6 events, shared temp repo. Generate a short sequence of simulator triggers and scene/rewind calls; snapshot HEAD/tags/adapter state around each `planRewind` call and assert no change; for `applyRewind`, construct a plan with a protected `needs_approval` action carrying a tampered `will_apply` status and assert no call occurs.
- **Feature: time-travel, Property 4: Applied calls and results match plan status exactly** — in-memory with a mock adapter, 100 runs. Generate a `PlanAction` list (mixed statuses) and an `approvals` subset, plus a subset of entityIds configured to make the mock adapter reject; assert the call set, result order, and outcomes.
- **Feature: time-travel, Property 5: History only grows and stays an ancestor chain** — git-backed, 8 runs, ≤6 events, one shared repo (same pattern as commit-engine's `history.property.test.ts`). Interleave triggers, `planRewind`, `applyRewind` (auto-approving all `needs_approval` actions to keep the test deterministic), `saveScene`, `listScenes`; after each operation, record HEAD and assert non-decreasing commit count and `git merge-base --is-ancestor <earlier> HEAD` for every previously seen sha.
- **Feature: time-travel, Property 6: Stale plans are rejected** — git-backed, 8 runs, ≤6 events, shared repo. Plan a rewind, trigger 1-6 further simulator changes, then call `applyRewind` and assert rejection plus zero recorded adapter calls (spy on the real adapter).
- **Feature: time-travel, Property 7: Rewind round-trip and idempotence** — git-backed, 8 runs, ≤6 events worth of entity/value variation, shared repo, only non-protected entities (`light.*`/`climate.*`) generated. Commit state A, then B, plan+apply back to A's commit, assert final adapter state equals A; immediately re-plan to the same target and assert no `will_apply` actions.
- **Feature: time-travel, Property 8: Scene save/list round-trip** — git-backed, 8 runs, ≤6 scenes, shared repo. Generate valid distinct scene names and shas from existing commits; save each, assert `listScenes()` contains and is sorted correctly; attempt a duplicate-name save with a different sha and assert rejection and no change.
- **Feature: time-travel, Property 9: Scene naming and sha validation reject invalid input** — in-memory for name validation (100 runs) and git-backed for sha validation (8 runs, shared repo). Generate strings violating `SCENE_NAME_PATTERN`; generate malformed/unknown sha strings.
- **Feature: time-travel, Property 10: Tag name collisions resolve deterministically** — in-memory, 100 runs. Generate a base name and a set of pre-existing suffixed names; assert `uniqueTagName` picks the smallest free suffix.
- **Feature: time-travel, Property 11: planScene is equivalent to planRewind on the scene's sha** — git-backed, 8 runs, shared repo. Save a scene at a generated point in a short history, compare `planScene(name)` to `planRewind(sha)`.
- **Feature: time-travel, Property 12: flush() commits pending changes without stopping the engine** — git-backed, 8 runs, ≤6 events, shared repo (mirrors commit-engine's own property-test pattern for batching). Generate 0-6 simulator triggers, call `flush()`, assert the commit/no-commit outcome, then trigger one more change and assert it still gets committed without calling `start()` again.

All tests run against the Simulator_Adapter and `os.tmpdir()`-based temp directories via the existing `withTempDir` helper, with no Docker or network dependency (Requirement 5.1). Given ≤6 events and 8 runs for git-backed properties and 100 runs for pure in-memory properties, the full suite is expected to finish within the 180-second Windows budget (Requirement 5.10), consistent with commit-engine's existing git-backed property tests. Every git-backed test sets an explicit timeout of at most 120 seconds (for example a per-test `timeout` argument of 120000 ms or less, or a `testTimeout` in the Vitest config that does not exceed it).
