# Design: event-capture

Small by intent: about half a day of work. Types come from `daemon/adapters/types.ts` and are not changed.

## Data flow

```
HA WebSocket ──► parse ──► normalize ──► Change_Filter ──► Cause_Detector ──► onChange callbacks
Simulator.trigger ───────► (own change check) ─────────────────────────────► onChange callbacks
```

The simulator skips the HA parsing step and uses the same filter helper (`isRealChange`) so both adapters share the "no real change" rule.

## Files

```
daemon/adapters/
  types.ts                  (existing)
  shared/
    filter.ts               isRealChange(old, new), isNoisy(entityId, domains), DEFAULT_NOISY_DOMAINS
    cause.ts                ContextRegistry (add, has, TTL eviction), detectCause(ctx, registry)
    redact.ts               redact(text, token): string
  ha/
    normalize.ts            toStateChange(rawEvent): StateChange | null  (pure)
    backoff.ts              nextDelay(attempt): number  (pure)
    ha-adapter.ts           HaAdapter class
    index.ts                export { HaAdapter }
  simulator/
    simulator-adapter.ts    SimulatorAdapter class + DEMO_HOUSE seed
    index.ts                export { SimulatorAdapter }
daemon/tests/
  normalize.test.ts
  filter.test.ts
  cause.test.ts
  backoff.test.ts
  redact.test.ts
  simulator.test.ts
  simulator.property.test.ts
```

Pure functions hold the logic, so the unit tests need no sockets.

## Key decisions

**Raw event parsing.** An HA `state_changed` event has `data.entity_id`, `data.old_state`, `data.new_state`, `context: { id, user_id }` and `time_fired`. `toStateChange` maps `old_state` and `new_state` to `EntityState` (`entity_id` to `entityId`, `attributes` kept as is). It returns `null` when `new_state` is null. `at` is `time_fired` converted with `new Date(...).toISOString()`.

**Return shape.** `StateChange` has no context field, so the normalizer returns `{ change, contextId, userId }` internally. The cause is resolved before the public `StateChange` is built. The public type is unchanged.

**Equality.** `isRealChange` compares `state` as strings and `attributes` with a small recursive deep-equal that ignores object key order. For `old === null`, it is always a real change. HA's `last_changed` and `last_updated` are not part of `EntityState`, so they never cause false changes.

**Cause detection and the race.** HA's WebSocket `call_service` result carries `context.id`, but the matching `state_changed` event can arrive before or after that result. `applyState` records the id when the result arrives. While at least one `applyState` is in flight, events with an unknown context id wait up to 250 ms in a FIFO queue before they are classified. Order is preserved because the queue is drained from the front only. With no calls in flight, events are classified immediately.

**Reconnect and resync.** `HaAdapter` keeps `lastKnown: Map<entityId, EntityState>`. Each emitted change updates it. After a reconnect it calls `get_states`, diffs against `lastKnown` with `isRealChange`, and emits one `StateChange` per difference (cause `"automation"`, since the real cause is unknown). `nextDelay(attempt) = min(30000, 1000 * 2^attempt)` plus up to 20% random jitter. The attempt counter resets after a successful authentication. An `auth_invalid` message stops the loop.

**Token safety.** The token only appears in the `auth` message. All log and error text goes through `redact(text, token)`, which replaces every occurrence with `***`. The adapter never logs raw frames or the config object. Errors thrown from the adapter are built from redacted messages.

**Configuration.** `HaAdapter` takes `{ url, token, noisyDomains?, logger? }`. `src/index.ts` will read `HA_URL`, `HA_TOKEN` and `NOISY_DOMAINS` through dotenv. Wiring the adapter into `src/index.ts` is out of scope; this feature only exports the classes.

**Simulator.** State lives in a `Map`. `trigger(entityId, partial, cause = "user")` merges `partial.state` and `partial.attributes` into the current entity, runs `isRealChange`, and if true updates the map and calls callbacks synchronously in registration order. Seed:

| entityId | state | attributes |
| --- | --- | --- |
| `light.crypt_kitchen` | `off` | `{ brightness: 0 }` |
| `light.attic` | `off` | `{ brightness: 0 }` |
| `light.seance_room` | `off` | `{ brightness: 0 }` |
| `climate.thermostat` | `heat` | `{ temperature: 20 }` |
| `lock.front_door` | `locked` | `{}` |

**Dependencies.** No new packages. Uses `ws` for the socket and `vitest` and `fast-check` for tests, all already in `daemon/package.json`. Tests for the HA adapter's pure parts need no socket. The adapter's socket loop is tested only through a fake `ws` server in one small test if time allows; it is not required.

## Testing approach

- Unit tests cover `toStateChange`, `isRealChange`, `isNoisy`, `detectCause`, `ContextRegistry` expiry (fake timers), `nextDelay` and `redact`.
- Property tests use a generator of `{ entityId from seed, state, attributes }` sequences. The test computes the expected real changes with a separate reference model (a plain object updated step by step) and compares count, order and the "old differs from new" invariant against what the simulator emitted.
- The token test runs `HaAdapter` against a closed local port with a captured logger and checks that the token string never appears in captured output or the thrown error.

## Out of scope

Committing to git, the rewind logic, protected-entity handling, persistence of `lastKnown`, and the HTTP API.
