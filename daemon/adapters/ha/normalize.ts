import type { EntityState, StateChange } from "../types.js";

export interface RawHaState {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
}

export interface RawHaEvent {
  data: {
    entity_id: string;
    old_state: RawHaState | null;
    new_state: RawHaState | null;
  };
  context?: { id?: string; user_id?: string | null };
  time_fired: string;
}

export interface NormalizedEvent {
  change: Omit<StateChange, "cause">;
  contextId: string | null;
  userId: string | null;
}

function toEntityState(raw: RawHaState): EntityState {
  return {
    entityId: raw.entity_id,
    state: raw.state,
    attributes: raw.attributes ?? {},
  };
}

/** Maps a raw HA `state_changed` event. Returns null when the entity was removed. */
export function toStateChange(event: RawHaEvent): NormalizedEvent | null {
  const { entity_id, old_state, new_state } = event.data;
  if (new_state === null || new_state === undefined) return null;
  return {
    change: {
      entityId: entity_id,
      oldState: old_state ? toEntityState(old_state) : null,
      newState: toEntityState(new_state),
      at: new Date(event.time_fired).toISOString(),
    },
    contextId: event.context?.id ?? null,
    userId: event.context?.user_id ?? null,
  };
}
