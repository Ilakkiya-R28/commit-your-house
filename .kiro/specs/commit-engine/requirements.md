# Requirements Document

## Introduction

commit-engine turns `StateChange` events from a `DeviceAdapter` (see `daemon/adapters/types.ts`) into git commits in a separate runtime repo under `DATA_DIR`. History is append-only: the engine never rewrites or removes commits. The engine also exposes a read-only API (`getLog`, `readStateAt`, `diffStates`) for the later time-travel and web UI features. The engine lives in `daemon/commit-engine/`, uses `simple-git`, and is testable against the simulator adapter without Docker.

## Glossary

- **Commit_Engine**: the component in `daemon/commit-engine/` that owns the runtime repo and writes commits.
- **Runtime_Repo**: the git repository at `DATA_DIR/house-repo`.
- **DATA_DIR**: the directory that holds the Runtime_Repo, read from the `DATA_DIR` environment variable or from an option passed to the Commit_Engine.
- **Entity_File**: the JSON file `house/<domain>/<object_id>.json` that stores one entity, where `<domain>` and `<object_id>` are the parts of `entityId` before and after the first `.`.
- **Serializer**: the component that converts an `EntityState` into Entity_File text.
- **Volatile_Attributes**: the configurable list of attribute names removed before writing. Default: `last_changed`, `last_updated`, `context`.
- **Batch**: the ordered list of `StateChange` events received within one Batch_Window.
- **Batch_Window**: the configurable time span, default 500 ms, that starts when the first `StateChange` of a Batch arrives.
- **Commit_Queue**: the single serialized queue through which all git write operations run.
- **Message_Formatter**: the component that builds commit messages.
- **Cause**: one of `"user"`, `"automation"`, `"ghost"` (from `StateChange.cause`), or `"mixed"` for a Batch with differing causes where not all are `"ghost"`.
- **Room**: the string value of the `room` attribute of a changed entity's `newState`, when present.
- **Read_API**: the functions `getLog`, `readStateAt` and `diffStates`.
- **Forbidden_Git_Operations**: `reset`, `rebase`, `commit --amend`, and push with `--force` or `--force-with-lease`.
- **Simulator_Adapter**: the in-memory `DeviceAdapter` in `daemon/adapters/simulator/`.

## Requirements

### Requirement 1: Runtime repo setup

**User Story:** As a house owner, I want the history repo created automatically, so that I can start the daemon without manual git steps.

#### Acceptance Criteria

1. WHEN the Commit_Engine starts and DATA_DIR does not exist, THE Commit_Engine SHALL create DATA_DIR, including any missing parent directories.
2. WHEN the Commit_Engine starts and the Runtime_Repo does not exist, THE Commit_Engine SHALL create `DATA_DIR/house-repo` and run `git init` in it, so that `DATA_DIR/house-repo` is a valid git repository before the start promise resolves.
3. WHEN the Commit_Engine starts and the Runtime_Repo already exists, THE Commit_Engine SHALL reuse the Runtime_Repo without modifying existing commits, so that the commit hashes and count are identical before and after start.
4. THE Commit_Engine SHALL use `simple-git` for all git operations.
5. THE Commit_Engine SHALL set the author and committer name and email of every commit to `Commit Your House <house@localhost>`, independent of any global or system git configuration.
6. WHEN the Commit_Engine starts and the Runtime_Repo has zero commits, THE Commit_Engine SHALL read `getAllStates()` from the adapter, write one Entity_File per entity returned, and create exactly one commit with the subject `Initial snapshot`.
7. WHEN the Commit_Engine starts and the Runtime_Repo has at least one commit, THE Commit_Engine SHALL skip the initial snapshot and create no new commit.
8. IF `git init` fails, creating DATA_DIR fails, or the initial snapshot fails (including `getAllStates()` rejecting, an Entity_File write failing, or the commit failing), THEN THE Commit_Engine SHALL reject its start promise with an error whose message names the failed step (one of `create DATA_DIR`, `git init`, or `initial snapshot`) and SHALL NOT create a partial `Initial snapshot` commit.
9. WHEN `getAllStates()` returns zero entities during the initial snapshot, THE Commit_Engine SHALL still create one commit with the subject `Initial snapshot`, allowing an empty commit.

### Requirement 2: File layout and canonical serialization

**User Story:** As a house owner, I want one stable file per device, so that git diffs show exactly what changed.

#### Acceptance Criteria

1. WHEN the Serializer writes an entity whose `entityId` is valid, THE Serializer SHALL write it to the Entity_File path `house/<domain>/<object_id>.json`, where `<domain>` and `<object_id>` are the parts of `entityId` before and after the first period.
2. WHEN the Serializer writes an Entity_File, THE Serializer SHALL write a JSON object containing exactly the top-level keys `entityId`, `state` and `attributes`, with no other top-level keys.
3. WHEN the Serializer writes an Entity_File, THE Serializer SHALL sort object keys in ascending Unicode code point order at every nesting level, preserve array element order, indent with 2 spaces, use LF line endings, and end the file with exactly one trailing newline.
4. WHEN the Serializer writes an Entity_File, THE Serializer SHALL remove from `attributes` every top-level attribute whose name is in the Volatile_Attributes list (default: `last_changed`, `last_updated`, `context`) before writing.
5. WHERE a custom Volatile_Attributes list is configured, THE Serializer SHALL use that list instead of the default list, and an empty custom list SHALL remove no attributes.
6. FOR ALL `EntityState` values, serializing the same value twice SHALL produce byte-identical text (determinism).
7. FOR ALL `EntityState` values, parsing the serialized text SHALL produce an object deeply equal to the original `EntityState` with the Volatile_Attributes removed from `attributes` (round-trip property).
8. IF an `entityId` does not match the pattern `^[a-z0-9_]+\.[a-z0-9_]+$` (exactly one period, each part 1 to 255 characters), THEN THE Commit_Engine SHALL skip that entity, write no file for it, continue processing the remaining entities, and log one warning that contains the `entityId`.
9. IF writing an Entity_File fails, THEN THE Commit_Engine SHALL leave any existing file at that path unchanged, log one error that contains the `entityId` and the failure reason, and continue processing the remaining entities.

### Requirement 3: Batching and serialized writes

**User Story:** As a house owner, I want bursts of changes grouped into one commit, so that history stays readable.

#### Acceptance Criteria

1. WHEN a `StateChange` arrives and no Batch is open, THE Commit_Engine SHALL open a Batch, add the `StateChange` as its first entry, and start the Batch_Window at the arrival of that `StateChange`.
2. WHILE a Batch is open, THE Commit_Engine SHALL append each arriving `StateChange` to the Batch in arrival order, without extending or restarting the Batch_Window.
3. WHEN the Batch_Window ends, THE Commit_Engine SHALL close the Batch and enqueue it on the Commit_Queue.
4. THE Commit_Engine SHALL use a Batch_Window of 500 ms by default and SHALL accept a different Batch_Window value from 1 ms to 60,000 ms as an option.
5. IF the Batch_Window option is outside 1 ms to 60,000 ms or is not an integer, THEN THE Commit_Engine SHALL reject the option with an error and SHALL NOT start with the invalid value.
6. WHEN a Batch contains several changes for the same entity, THE Commit_Engine SHALL write only the `newState` of the last change for that entity, where last means latest in arrival order.
7. WHEN a Batch leaves every Entity_File byte-identical to the committed version, THE Commit_Engine SHALL skip the commit and create no git commit for that Batch.
8. THE Commit_Engine SHALL run at most one git write operation at a time through the Commit_Queue, in the order the Batches were enqueued.
9. WHEN `stop()` is called, THE Commit_Engine SHALL close the open Batch (if any), enqueue it, wait for the Commit_Queue to drain, and then resolve the returned promise.
10. IF a commit fails, THEN THE Commit_Engine SHALL log an error that identifies the failed Batch, discard that Batch without retrying it, and continue processing the next queued Batch.
11. IF a `StateChange` arrives after `stop()` has been called, THEN THE Commit_Engine SHALL ignore it and SHALL NOT open a new Batch.

### Requirement 4: Commit messages

**User Story:** As a house owner, I want readable commit messages, so that I can scan the log and see what happened and who did it.

#### Acceptance Criteria

1. WHEN a Batch results in exactly one changed entity, THE Message_Formatter SHALL set the subject to `<entity_id>: <old> -> <new>`, where `<old>` is the previous `state` (or `none` when `oldState` is null) and `<new>` is the new `state`.
2. WHEN a Batch results in more than one changed entity, THE Message_Formatter SHALL set the subject to `<n> changes: <entity_id>, <entity_id>, ...`, where `<n>` is the count of distinct changed entities, and SHALL list distinct entity ids separated by `, ` in the order of their first appearance in the Batch.
3. WHEN a Batch results in more than 5 changed entities, THE Message_Formatter SHALL list the first 5 entity ids in the subject, followed by `, +<k> more`, where `<k>` is the number of remaining entities.
4. WHEN the Message_Formatter composes a message, THE Message_Formatter SHALL separate the subject from the trailer block with exactly one blank line, and SHALL write the trailer lines in this order: `Cause`, `Room` (if present), `At`.
5. WHEN every change in the Batch has Cause `"ghost"`, THE Message_Formatter SHALL set the trailer to `Cause: ghost`.
6. WHEN all changes in the Batch have the same Cause that is not `"ghost"`, THE Message_Formatter SHALL set the trailer to `Cause: <that Cause>`.
7. WHEN the changes in the Batch have more than one distinct Cause, THE Message_Formatter SHALL set the trailer to `Cause: mixed`.
8. WHERE the `room` attribute of `newState` is a non-empty string for at least one changed entity, THE Message_Formatter SHALL add the trailer line `Room: <name>`, listing the distinct Room names in order of first appearance, separated by `, `. IF no changed entity has a non-empty `room` attribute, THEN THE Message_Formatter SHALL omit the `Room` trailer line.
9. WHEN the Commit_Engine creates the first commit, THE Message_Formatter SHALL set the subject to `Initial snapshot` and the trailer to `Cause: automation`.
10. WHEN the Message_Formatter composes a message for a Batch, THE Message_Formatter SHALL add the trailer line `At: <ISO 8601 UTC timestamp>`, using the `at` timestamp of the last change in the Batch, formatted as `YYYY-MM-DDTHH:mm:ss.sssZ`.

### Requirement 5: Read API

**User Story:** As a developer of time-travel and the web UI, I want to read history without risk, so that I can build features on top of it.

#### Acceptance Criteria

1. WHEN `getLog(limit)` is called with an integer `limit` from 1 to 10,000, THE Commit_Engine SHALL return a list of at most `limit` entries of the form `{ sha, message, cause, at }`, ordered newest first by commit time, and SHALL return an empty list if the Runtime_Repo has no commits.
2. IF `getLog(limit)` is called with a `limit` that is not an integer from 1 to 10,000 (including 0, negative, fractional, NaN, or non-number values), THEN THE Commit_Engine SHALL reject with a `RangeError` and SHALL NOT read the Runtime_Repo.
3. WHEN `readStateAt(sha)` is called with the full 40-character sha of an existing commit, THE Commit_Engine SHALL return an `EntityState[]` containing exactly one element for every Entity_File present in that commit, sorted ascending by `entityId`, and SHALL return an empty array if the commit contains no Entity_Files.
4. WHEN `diffStates(shaA, shaB)` is called with the shas of two existing commits, THE Commit_Engine SHALL return one entry for each entity that is present in only one commit (added or removed) or present in both with different state, each entry containing its `entityId`, its state at `shaA` (or `null` if absent), and its state at `shaB` (or `null` if absent), sorted ascending by `entityId`, and SHALL omit entities whose state is identical in both commits.
5. IF `readStateAt` or `diffStates` receives a sha that does not exist in the Runtime_Repo or is not a well-formed 40-character hexadecimal string, THEN THE Commit_Engine SHALL reject with an `Error` whose message includes the offending sha, and SHALL return no partial result.
6. THE Read_API SHALL leave the Runtime_Repo's refs, index and working tree byte-for-byte unchanged by every call to `getLog`, `readStateAt` and `diffStates`, whether the call succeeds or rejects.
7. FOR ALL commits `a` in the Runtime_Repo, `diffStates(a, a)` SHALL return an empty list.

### Requirement 6: Append-only safety

**User Story:** As a house owner, I want history that can never be rewritten, so that I can trust the log.

#### Acceptance Criteria

1. THE Commit_Engine SHALL NOT invoke any Forbidden_Git_Operation (`reset`, `rebase`, `commit --amend`, `push --force`, `push --force-with-lease`) at any time, including during error recovery.
2. THE Commit_Engine SHALL write only Entity_Files and commits into the Runtime_Repo, and SHALL leave every file outside the Runtime_Repo directory unchanged.
3. THE Commit_Engine SHALL exclude the value of `HA_TOKEN` and the values of all other environment variables from Entity_Files and commit messages.
4. IF an entity attribute value equals the value of `HA_TOKEN`, THEN THE Commit_Engine SHALL replace that value with the literal text `[redacted]` before writing the Entity_File and before composing the commit message, and SHALL still commit the remaining attributes.
5. IF `HA_TOKEN` is unset or an empty string, THEN THE Commit_Engine SHALL skip the `HA_TOKEN` comparison, so that empty attribute values are not replaced with `[redacted]`.
6. WHEN the source files under `daemon/commit-engine/` are scanned, THE test suite SHALL pass only if none of them contains the git operations `reset`, `rebase`, `--amend`, `--force`, `--force-with-lease`, or `push`, and SHALL fail with the name of each offending file otherwise.

### Requirement 7: Testing

**User Story:** As a developer, I want automated tests that need no Docker, so that I can trust changes quickly.

#### Acceptance Criteria

1. WHEN the test suite is run with `vitest`, THE test suite SHALL execute against the Simulator_Adapter and a temporary directory for DATA_DIR, using `fast-check` for property tests, with no Docker daemon and no network connection required.
2. THE test suite SHALL include unit tests for canonical serialization, batching (using fake timers), and the Message_Formatter, with at least one test per unit that asserts an exact expected output for a fixed input.
3. FOR ALL generated sequences of 0 to 50 `StateChange` events driven through the Simulator_Adapter, THE test suite SHALL assert that `readStateAt(HEAD)` equals the Simulator_Adapter's final states after the Volatile_Attributes are removed (replay property).
4. FOR ALL generated sequences of 0 to 50 `StateChange` events, THE test suite SHALL assert that the number of commits made after the initial snapshot is less than or equal to the number of Batches, and that every commit contains a non-empty diff (count property).
5. FOR ALL generated input sequences of 0 to 50 `StateChange` events, THE test suite SHALL assert that two runs on fresh repos produce byte-identical Entity_File contents at the final commit (determinism property).
6. FOR ALL generated sequences of 0 to 50 operations (changes, flushes, Read_API calls), THE test suite SHALL assert that the commit count after each operation is greater than or equal to the commit count before it (history never shrinks property).
7. THE test suite SHALL include a test that scans the commit-engine source files for each Forbidden_Git_Operation and for `push`, and that fails with a message naming the file and the matched operation when any is found.
8. WHEN a test finishes, whether it passes or fails, THE test suite SHALL delete every temporary directory it created, leaving zero test-created directories under the system temporary directory.
9. THE test suite SHALL run each in-memory property test for at least 100 generated cases and each git-backed property test for at least 8 generated cases, and SHALL complete the full suite in 60 seconds or less on a developer machine.
