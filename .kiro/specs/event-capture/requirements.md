# Requirements: event-capture

## Introduction

event-capture turns smart-home state changes into normalized `StateChange` events. It uses the `EntityState`, `StateChange` and `DeviceAdapter` types in `daemon/adapters/types.ts`. It has two adapters: one for Home Assistant (HA) and an in-memory simulator for tests and demos. It does not write commits; the commit engine consumes these events in a later feature.

## Glossary

- **HA_Adapter**: the `DeviceAdapter` in `daemon/adapters/ha/` that talks to Home Assistant over WebSocket.
- **Simulator_Adapter**: the in-memory `DeviceAdapter` in `daemon/adapters/simulator/`.
- **Change_Filter**: the component that decides whether a raw change is emitted.
- **Cause_Detector**: the component that labels a change `"user"`, `"automation"` or `"ghost"`.
- **Context_Registry**: the set of HA context ids issued by the daemon itself.
- **Noisy_Domain_List**: a configurable list of entity domains to ignore. Default: `sun`, `weather`, `update`, `person`, `device_tracker`.
- **Real change**: an event where `state` or `attributes` differ from the previous known value, compared by deep equality.

## Requirements

### 1. Home Assistant adapter

**User story:** As a house owner, I want every device change in Home Assistant captured, so that none of them are missing from history.

#### Acceptance criteria

1. WHEN the HA_Adapter starts, THE HA_Adapter SHALL open a WebSocket connection to `HA_URL` and authenticate with `HA_TOKEN`.
2. WHEN authentication succeeds, THE HA_Adapter SHALL subscribe to `state_changed` events.
3. IF Home Assistant rejects the authentication, THEN THE HA_Adapter SHALL stop reconnecting and report an authentication error.
4. WHEN `getAllStates()` is called, THE HA_Adapter SHALL return an `EntityState` for every entity that Home Assistant currently reports.
5. WHEN a `state_changed` event arrives, THE HA_Adapter SHALL convert it into a `StateChange` with `oldState` (or `null` if the entity is new), `newState`, and `at` as an ISO 8601 UTC timestamp, and pass it to the registered `onChange` callbacks.
6. WHEN a `state_changed` event reports an entity removed (new state is null), THE HA_Adapter SHALL NOT emit a `StateChange`.
7. WHEN the connection drops, THE HA_Adapter SHALL reconnect automatically with exponential backoff, starting at 1 s, doubling each attempt, capped at 30 s, with random jitter.
8. WHEN a reconnection succeeds, THE HA_Adapter SHALL re-subscribe and fetch the full state, and SHALL emit a `StateChange` for each entity whose state or attributes differ from the last known value.
9. THE HA_Adapter SHALL NOT include `HA_TOKEN` in any log line or error message.

### 2. Cause detection

**User story:** As a house owner, I want to know who caused a change, so that I can tell my own actions from the house's own.

#### Acceptance criteria

1. WHEN a change carries a context id that is in the Context_Registry, THE Cause_Detector SHALL label it `"ghost"`.
2. WHEN a change is not labeled `"ghost"` and its context has a non-null `user_id`, THE Cause_Detector SHALL label it `"user"`.
3. WHEN a change matches neither of the above, THE Cause_Detector SHALL label it `"automation"`.
4. WHEN the HA_Adapter's `applyState` call receives a context id from Home Assistant, THE HA_Adapter SHALL add that id to the Context_Registry.
5. WHILE an `applyState` call is awaiting its result, THE HA_Adapter SHALL hold events with an unknown context id for at most 250 ms before labeling them, so that the registry has a chance to learn the id.
6. THE Cause_Detector SHALL evict registry entries after 60 s.

### 3. Filtering

**User story:** As a house owner, I want only meaningful changes in history, so that the timeline is not full of noise.

#### Acceptance criteria

1. WHEN an event's old and new `state` and `attributes` are deeply equal, THE Change_Filter SHALL drop the event.
2. WHEN an event's entity domain (the part of `entityId` before the first `.`) is in the Noisy_Domain_List, THE Change_Filter SHALL drop the event.
3. THE Noisy_Domain_List SHALL be configurable through the adapter options and through an optional `NOISY_DOMAINS` environment variable (comma-separated), with the default given in the Glossary.
4. WHEN the event passes both checks, THE Change_Filter SHALL pass it on unchanged.

### 4. Simulator adapter

**User story:** As a developer, I want a fake house, so that I can build and test without Home Assistant or Docker.

#### Acceptance criteria

1. THE Simulator_Adapter SHALL implement `DeviceAdapter` entirely in memory, with no network access and no Docker.
2. WHEN a Simulator_Adapter is created with the default seed, THE Simulator_Adapter SHALL contain `light.crypt_kitchen`, `light.attic`, `light.seance_room`, `climate.thermostat` and `lock.front_door`.
3. WHEN `getAllStates()` is called, THE Simulator_Adapter SHALL return the current state of all its entities.
4. WHEN `trigger(entityId, partialState, cause?)` is called with a real change, THE Simulator_Adapter SHALL update the entity and emit exactly one `StateChange` to every `onChange` callback. `cause` defaults to `"user"`.
5. WHEN `trigger` is called with a value equal to the current state and attributes, THE Simulator_Adapter SHALL emit nothing.
6. WHEN `trigger` is called for an unknown entity id, THE Simulator_Adapter SHALL reject with an error.
7. WHEN `applyState` is called, THE Simulator_Adapter SHALL behave as `trigger` with cause `"ghost"`.
8. THE Simulator_Adapter SHALL emit changes in the order they were triggered.

### 5. Testing

**User story:** As a developer, I want automated tests for the capture rules, so that they stay correct as the project grows.

#### Acceptance criteria

1. THE test suite SHALL include vitest unit tests for event normalization, covering a new entity, a changed state, changed attributes only, and a removed entity.
2. THE test suite SHALL include vitest unit tests for the Change_Filter, covering equal events, each default noisy domain, a custom noisy list, and a passing event.
3. THE test suite SHALL include vitest unit tests for the Cause_Detector, covering `ghost`, `user`, `automation` and registry expiry.
4. THE test suite SHALL include a fast-check property: for any generated sequence of triggers against the Simulator_Adapter, the number of emitted `StateChange` events equals the number of real changes in the sequence.
5. THE test suite SHALL include a fast-check property: the emitted events appear in the same order as the real changes in the sequence.
6. THE test suite SHALL include a fast-check property: no emitted `StateChange` has `oldState` and `newState` with equal `state` and equal `attributes`.
7. THE test suite SHALL include a unit test that fails if the token string appears in any logged or thrown message during a failed connection.
8. THE test suite SHALL run without network access and without Docker.
