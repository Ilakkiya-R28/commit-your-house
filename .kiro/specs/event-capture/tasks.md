# Implementation Plan: event-capture

## Overview

Implement the event-capture adapters in TypeScript under `daemon/adapters/`. Shared helpers (filter, cause detection, redaction) come first, then the Simulator adapter, then pure Home Assistant normalization and backoff code, then the Home Assistant adapter that wires them together, then a final checkpoint. Estimated total: about 4 hours. Each task lists the requirements it covers.

## Tasks

- [x] 1. Shared helpers (`daemon/adapters/shared/`)
  - [x] 1.1 `filter.ts`: `DEFAULT_NOISY_DOMAINS`, `isNoisy`, deep-equal, `isRealChange` _(Req 3.1, 3.2, 3.3, 3.4)_
  - [x] 1.2 `cause.ts`: `ContextRegistry` with 60 s TTL and `detectCause` _(Req 2.1, 2.2, 2.3, 2.6)_
  - [x] 1.3 `redact.ts`: `redact(text, token)` _(Req 1.9)_
  - [x] 1.4 Unit tests: `filter.test.ts`, `cause.test.ts` (fake timers for expiry), `redact.test.ts` _(Req 5.2, 5.3)_

- [x] 2. Simulator adapter (`daemon/adapters/simulator/`)
  - [x] 2.1 `SimulatorAdapter` with the demo seed, `getAllStates`, `onChange`, `trigger`, `applyState` _(Req 4.1 to 4.8)_
  - [x] 2.2 `index.ts` exports
  - [x] 2.3 Unit tests in `simulator.test.ts`: seed contents, no-op trigger, unknown entity rejects, `applyState` emits `"ghost"`
  - [x] 2.4 Property tests in `simulator.property.test.ts` against a reference model: count, order, old differs from new _(Req 5.4, 5.5, 5.6)_

- [x] 3. Home Assistant normalization (pure code)
  - [x] 3.1 `ha/normalize.ts`: `toStateChange` for new, changed, attribute-only and removed entities; ISO `at` _(Req 1.5, 1.6)_
  - [x] 3.2 `ha/backoff.ts`: `nextDelay` with cap and jitter _(Req 1.7)_
  - [x] 3.3 Unit tests: `normalize.test.ts`, `backoff.test.ts` _(Req 5.1)_

- [x] 4. Home Assistant adapter (`ha/ha-adapter.ts`)
  - [x] 4.1 Connect, `auth_required` / `auth` / `auth_ok` handshake, stop on `auth_invalid` _(Req 1.1, 1.3)_
  - [x] 4.2 Subscribe to `state_changed`; run each event through normalize, filter, cause, then callbacks _(Req 1.2, 1.5, 3.x)_
  - [x] 4.3 `getAllStates()` via `get_states` _(Req 1.4)_
  - [x] 4.4 `applyState` via `call_service`, register the returned context id, hold unknown-context events up to 250 ms while calls are in flight _(Req 2.4, 2.5)_
  - [x] 4.5 Reconnect loop with backoff; on success re-subscribe, resync with `get_states`, and emit diffs against `lastKnown` _(Req 1.7, 1.8)_
  - [x] 4.6 Route every log and thrown message through `redact` _(Req 1.9)_
  - [x] 4.7 `ha/index.ts` exports
  - [x] 4.8 Test: connect to a closed local port with a capturing logger; assert the token never appears _(Req 5.7)_

- [~] 5. Checkpoint
  - [x] 5.1 Run `npm run build` and `npm test` in `daemon/`; both pass with no network or Docker _(Req 5.8)_
  - [ ] 5.2 Optional: manual smoke test against the Docker Home Assistant using the `crypt_kitchen`, `attic` and `seance_room` input booleans

## Notes

- Each task references the requirements it covers for traceability.
- Task 5.2 is optional and needs the Docker Home Assistant instance running.
- Run tests with `npm test` from `daemon/`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "2.1", "3.1", "3.2"] },
    { "id": 1, "tasks": ["1.4", "2.2", "2.3", "2.4", "3.3", "4.1"] },
    { "id": 2, "tasks": ["4.2", "4.3", "4.4"] },
    { "id": 3, "tasks": ["4.5", "4.6"] },
    { "id": 4, "tasks": ["4.7", "4.8"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2"] }
  ]
}
```
