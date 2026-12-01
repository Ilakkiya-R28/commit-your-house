# Requirements Document

## Introduction

time-travel rewinds the house to an earlier commit without rewriting history. A rewind compares the state at HEAD with the state at a target commit, shows a plan, and then applies the differences through `DeviceAdapter.applyState`. The adapter marks each call as a ghost action, so the Commit_Engine records the resulting commit with `Cause: ghost`. The rewind is therefore a new commit on top of the existing history, and a tag marks it. Named restore points ("scenes") are git tags that can be previewed and applied like any commit.

Protected devices (locks, alarms, covers and any entity named in configuration) are never restored automatically. They appear in the plan as needing human approval. Every plan is previewed before it is applied.

time-travel uses the Read_API of the commit-engine (`readStateAt`, `diffStates`, `getLog`) and the `DeviceAdapter` interface. It lives in `daemon/time-travel/` (planning, applying, scenes) and `daemon/safety/` (protected-entity policy). It is testable against the Simulator_Adapter without Docker.

## Glossary

- **Time_Travel**: the component in `daemon/time-travel/` that plans and applies rewinds and manages scenes.
- **Safety_Policy**: the component in `daemon/safety/` that decides whether an entity is protected and supplies the friendly reason.
- **Commit_Engine**: the component in `daemon/commit-engine/` that owns the Runtime_Repo and exposes the Read_API.
- **Runtime_Repo**: the git repository at `DATA_DIR/house-repo`.
- **Read_API**: the Commit_Engine functions `getLog`, `readStateAt` and `diffStates`.
- **DeviceAdapter**: the hardware interface in `daemon/adapters/types.ts`, including `applyState(entityId, desired)`.
- **Simulator_Adapter**: the in-memory DeviceAdapter in `daemon/adapters/simulator/`.
- **Target_Sha**: the full 40-character commit sha a rewind restores.
- **Rewind_Plan**: the object returned by `planRewind`, containing the Target_Sha, the HEAD sha at planning time and a list of Plan_Actions.
- **Plan_Action**: an object `{ entityId, from, to, status, reason }`. `from` is the entity state at HEAD, `to` is the entity state at the Target_Sha, and `reason` is a friendly string present when `status` is not `will_apply`.
- **Plan_Status**: one of `will_apply`, `needs_approval`, `unsupported`.
- **Protected_Entity**: an entity whose domain is in the Protected_Domains list, or whose `entityId` is in the Protected_Entity_List.
- **Protected_Domains**: the configurable list of domains, default `lock`, `alarm_control_panel`, `cover`.
- **Protected_Entity_List**: the configurable list of individual `entityId` values, default empty.
- **Approvals**: the list of `entityId` values that the caller of `applyRewind` explicitly approves.
- **Rewind_Result**: the object returned by `applyRewind`, containing one Action_Result per Plan_Action, the Rewind_Tag name and the resulting commit sha.
- **Action_Result**: an object `{ entityId, outcome, error }`, where `outcome` is `applied`, `failed` or `skipped`.
- **Rewind_Tag**: the git tag `rewind-<shortsha>-<timestamp>`, where `<shortsha>` is the first 7 characters of the Target_Sha and `<timestamp>` is the UTC time formatted `YYYYMMDDTHHmmssSSSZ`.
- **Scene**: a named restore point stored as the git tag `scene/<name>`.
- **Scene_Name**: a string of 1 to 64 characters, each a lowercase letter `a-z`, a digit `0-9` or a hyphen.
- **Forbidden_Git_Operations**: `reset`, `rebase`, `commit --amend`, and push with `--force` or `--force-with-lease`.
- **Entity_Equality**: two entity states are equal when `state` is identical and `attributes` are deeply equal, regardless of key order.

## Requirements

### Requirement 1: Rewind plan

**User Story:** As a house owner, I want to preview what a rewind would change, so that I can decide before anything moves.

#### Acceptance Criteria

1. WHEN `planRewind(targetSha)` is called with an existing Target_Sha, THE Time_Travel SHALL read the state at HEAD and the state at the Target_Sha through the Read_API and return a Rewind_Plan.
2. WHEN an entity exists at both HEAD and the Target_Sha and the two states are not equal under Entity_Equality, THE Time_Travel SHALL add one Plan_Action with `from` set to the HEAD state and `to` set to the Target_Sha state.
3. WHEN an entity exists at both HEAD and the Target_Sha and the two states are equal under Entity_Equality, THE Time_Travel SHALL add no Plan_Action for that entity.
4. WHEN an entity exists at HEAD but not at the Target_Sha, THE Time_Travel SHALL add one Plan_Action with `to` set to null and `status` set to `unsupported`.
5. WHEN an entity exists at the Target_Sha but not at HEAD, THE Time_Travel SHALL add one Plan_Action with `from` set to null and `status` set to `unsupported`.
6. WHEN an entity is not a Protected_Entity and has a Plan_Action with both `from` and `to` set, THE Time_Travel SHALL set the `status` of that Plan_Action to `will_apply`.
7. THE Time_Travel SHALL sort the Plan_Actions of a Rewind_Plan in ascending order of `entityId`.
8. WHILE `planRewind` runs, THE Time_Travel SHALL leave the Runtime_Repo, the adapter state and the Safety_Policy configuration unchanged.
9. IF the Target_Sha is not 40 hexadecimal characters or does not name a commit in the Runtime_Repo, THEN THE Time_Travel SHALL reject with an error whose message contains the Target_Sha and SHALL return no Rewind_Plan.
10. WHEN the Target_Sha equals the HEAD sha, THE Time_Travel SHALL return a Rewind_Plan with an empty Plan_Action list.

### Requirement 2: Safety policy for protected entities

**User Story:** As a house owner, I want locks, alarms and doors never restored without my say-so, so that a rewind cannot make my home unsafe.

#### Acceptance Criteria

1. THE Safety_Policy SHALL treat every entity whose domain is in the Protected_Domains list as a Protected_Entity.
2. THE Safety_Policy SHALL treat every entity whose `entityId` is in the Protected_Entity_List as a Protected_Entity.
3. THE Safety_Policy SHALL use the Protected_Domains `lock`, `alarm_control_panel` and `cover` and an empty Protected_Entity_List when no configuration is supplied.
4. WHERE a configuration supplies Protected_Domains or a Protected_Entity_List, THE Safety_Policy SHALL use the supplied values in addition to the default Protected_Domains.
5. WHEN a Plan_Action has both `from` and `to` set and its entity is a Protected_Entity, THE Time_Travel SHALL set the `status` of that Plan_Action to `needs_approval`.
6. WHEN a Plan_Action has `status` `needs_approval`, THE Safety_Policy SHALL supply a non-empty friendly `reason` string that names the entity in words, for example `I won't unlock your front door for you.` for `lock.front_door`.
7. WHEN a Plan_Action has `status` `unsupported`, THE Time_Travel SHALL set a non-empty friendly `reason` string on that Plan_Action.
8. THE Time_Travel SHALL never assign the status `will_apply` to a Plan_Action whose entity is a Protected_Entity.
9. IF a Rewind_Plan passed to `applyRewind` contains a Plan_Action for a Protected_Entity with `status` `will_apply`, THEN THE Time_Travel SHALL treat that Plan_Action as `needs_approval`.

### Requirement 3: Applying a rewind

**User Story:** As a house owner, I want to apply a previewed rewind and get a clear report, so that I know what changed and what did not.

#### Acceptance Criteria

1. WHEN `applyRewind(plan, approvals)` is called with a Rewind_Plan returned by `planRewind`, THE Time_Travel SHALL call `adapter.applyState(entityId, to)` once for every Plan_Action with `status` `will_apply`.
2. WHEN `applyRewind(plan, approvals)` is called, THE Time_Travel SHALL call `adapter.applyState(entityId, to)` once for every Plan_Action with `status` `needs_approval` whose `entityId` is listed in the Approvals.
3. THE Time_Travel SHALL make no `adapter.applyState` call for a Plan_Action with `status` `unsupported`.
4. THE Time_Travel SHALL make no `adapter.applyState` call for a Plan_Action with `status` `needs_approval` whose `entityId` is not listed in the Approvals.
5. THE Time_Travel SHALL accept no wildcard, "all" or flag form of approval, so that each approval names exactly one `entityId`.
6. THE Time_Travel SHALL apply every `adapter.applyState` call through the DeviceAdapter, so that the adapter registers the call and the Commit_Engine records the resulting commit with `Cause: ghost`. The Simulator_Adapter's `applyState` SHALL emit its resulting StateChange with cause `"ghost"`, so that rewind commits are labeled `Cause: ghost`. Ordinary `trigger()` calls keep cause `"user"`.
7. WHEN every Plan_Action has been processed, THE Time_Travel SHALL flush the Commit_Engine so that the commit produced by the rewind exists before `applyRewind` resolves.
8. WHEN the Runtime_Repo has a new commit after the flush, THE Time_Travel SHALL create one Rewind_Tag on the new HEAD commit and return its name in the Rewind_Result.
9. WHEN the Runtime_Repo has no new commit after the flush, THE Time_Travel SHALL create no Rewind_Tag and return a null tag name in the Rewind_Result.
10. IF a Rewind_Tag with the generated name already exists, THEN THE Time_Travel SHALL append a hyphen and the smallest integer from 2 upward that yields an unused name.
11. IF `adapter.applyState` rejects for one Plan_Action, THEN THE Time_Travel SHALL record an Action_Result with `outcome` `failed` and the error message for that entity and SHALL continue with the remaining Plan_Actions.
12. THE Time_Travel SHALL return in the Rewind_Result one Action_Result for every Plan_Action of the plan, in the order of the plan, with `outcome` `applied` for successful calls and `skipped` for Plan_Actions that received no call.
13. THE Time_Travel SHALL create no commit by any means other than `adapter.applyState` calls observed by the Commit_Engine.
14. THE Time_Travel SHALL use no Forbidden_Git_Operations, so that every commit present before a rewind remains reachable from HEAD after it.
15. IF the plan was not returned by `planRewind`, THEN THE Time_Travel SHALL reject `applyRewind` with an error that states the plan must be previewed first, and SHALL make no `adapter.applyState` call.
16. IF the HEAD sha at the time of `applyRewind` differs from the HEAD sha recorded in the Rewind_Plan, THEN THE Time_Travel SHALL reject `applyRewind` with an error that states the plan is stale, and SHALL make no `adapter.applyState` call.
17. FOR ALL pairs of states A and B that contain the same entities and no Protected_Entity, applying the plan that restores A from B SHALL leave the adapter state equal to A under Entity_Equality (round-trip property).
18. FOR ALL states, applying a rewind to a Target_Sha and then planning a rewind to the same Target_Sha SHALL yield a Rewind_Plan that contains no `will_apply` Plan_Action (idempotence property).

### Requirement 4: Scenes

**User Story:** As a house owner, I want to name a moment such as "movie-night", so that I can return to it later.

#### Acceptance Criteria

1. WHEN `saveScene(name, sha)` is called with a valid Scene_Name and an existing commit sha, THE Time_Travel SHALL create the lightweight git tag `scene/<name>` pointing at that commit.
2. IF the Scene_Name contains any character other than lowercase letters, digits and hyphens, is empty or is longer than 64 characters, THEN THE Time_Travel SHALL reject `saveScene` with an error whose message contains the Scene_Name and SHALL create no tag.
3. IF the sha is not 40 hexadecimal characters or does not name a commit in the Runtime_Repo, THEN THE Time_Travel SHALL reject `saveScene` with an error whose message contains the sha and SHALL create no tag.
4. IF the tag `scene/<name>` already exists, THEN THE Time_Travel SHALL reject `saveScene` with an error whose message contains the Scene_Name and SHALL leave the existing tag pointing at its original commit.
5. WHEN `listScenes()` is called, THE Time_Travel SHALL return one entry `{ name, sha, date }` for every `scene/` tag, sorted in ascending order of `name`, where `date` is the commit date of the tagged commit in ISO 8601 UTC format.
6. WHEN `listScenes()` is called and no `scene/` tag exists, THE Time_Travel SHALL return an empty list.
7. WHEN `planScene(name)` is called with the name of an existing Scene, THE Time_Travel SHALL return the Rewind_Plan that `planRewind` returns for the sha of that Scene.
8. IF `planScene` is called with a name that is not an existing Scene, THEN THE Time_Travel SHALL reject with an error whose message contains the name.
9. THE Time_Travel SHALL apply a Rewind_Plan created from a Scene with `applyRewind` under the same rules as any other Rewind_Plan.
10. FOR ALL valid Scene_Names and existing commit shas, saving a Scene and then listing Scenes SHALL return an entry with that name and that sha (round-trip property).

### Requirement 5: Automated testing

**User Story:** As a developer, I want a fast test suite for time-travel, so that I can run it on Windows without timeouts.

#### Acceptance Criteria

1. THE test suite SHALL use `vitest` for unit tests and `fast-check` for property tests, and SHALL need no Docker or network access.
2. THE test suite SHALL include unit tests for planning, protected-entity handling and Scene_Name validation.
3. THE test suite SHALL run every property test on pure logic or in-memory state with at least 100 runs.
4. WHERE a test needs a real git repository, THE test suite SHALL run at most 8 runs, generate sequences of at most 6 events, use real timers and reuse one Runtime_Repo for all runs of that test.
5. THE test suite SHALL include a property test showing that no Protected_Entity ever has the status `will_apply`.
6. THE test suite SHALL include a property test showing that `applyRewind` without Approvals makes no `adapter.applyState` call for a Protected_Entity.
7. THE test suite SHALL include a property test showing that applying the same rewind twice changes nothing the second time.
8. THE test suite SHALL include a property test showing that the commit count of the Runtime_Repo never decreases and that the earlier HEAD stays an ancestor of the later HEAD across planning, applying and scene operations.
9. THE test suite SHALL include one git-backed example test that applies a rewind through the Simulator_Adapter and verifies that the resulting commit has `Cause: ghost` in `getLog` and that the Rewind_Tag points at it.
10. WHEN the full time-travel test suite runs on Windows, THE test suite SHALL finish within 180 seconds and each git-backed test SHALL have an explicit timeout of at most 120 seconds.

### Requirement 6: Forbidden-operations scan and engine support

**User Story:** As a maintainer, I want history-rewriting operations impossible in the new code, so that append-only history is enforced by a test.

#### Acceptance Criteria

1. THE forbidden-operations source scan SHALL cover the directories `daemon/commit-engine`, `daemon/time-travel` and `daemon/safety`.
2. THE source files in `daemon/time-travel` and `daemon/safety` SHALL contain none of the words `reset`, `rebase`, `amend`, `force` and `push` in code or comments, matched case-insensitively and as substrings. The source SHALL use words like "restore", "revert-to" or "apply" instead of the forbidden words, including the substrings inside longer words such as "enforce".
3. IF the scan finds a match, THEN THE scan test SHALL fail with a message that names the file, the line and the matched text.
4. THE Commit_Engine SHALL expose a `flush()` method that closes the open Batch and resolves after the Commit_Queue has drained, without stopping the Commit_Engine.
5. WHEN `flush()` is called while no Batch is open and the Commit_Queue is empty, THE Commit_Engine SHALL resolve without creating a commit.
