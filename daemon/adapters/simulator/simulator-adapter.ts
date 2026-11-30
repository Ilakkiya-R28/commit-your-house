import type { DeviceAdapter, EntityState, StateChange } from "../types.js";
import { isRealChange } from "../shared/filter.js";

export const DEMO_HOUSE: readonly EntityState[] = [
  { entityId: "light.crypt_kitchen", state: "off", attributes: { brightness: 0 } },
  { entityId: "light.attic", state: "off", attributes: { brightness: 0 } },
  { entityId: "light.seance_room", state: "off", attributes: { brightness: 0 } },
  { entityId: "climate.thermostat", state: "heat", attributes: { temperature: 20 } },
  { entityId: "lock.front_door", state: "locked", attributes: {} },
];

export interface PartialState {
  state?: string;
  attributes?: Record<string, unknown>;
}

const clone = (s: EntityState): EntityState => ({
  entityId: s.entityId,
  state: s.state,
  attributes: { ...s.attributes },
});

export class SimulatorAdapter implements DeviceAdapter {
  private readonly states = new Map<string, EntityState>();
  private readonly callbacks: Array<(c: StateChange) => void> = [];

  constructor() {
    for (const e of DEMO_HOUSE) this.states.set(e.entityId, clone(e));
  }

  async getAllStates(): Promise<EntityState[]> {
    return [...this.states.values()].map(clone);
  }

  onChange(cb: (c: StateChange) => void): void {
    this.callbacks.push(cb);
  }

  async trigger(
    entityId: string,
    partial: PartialState,
    cause: StateChange["cause"] = "user",
  ): Promise<void> {
    const old = this.states.get(entityId);
    if (!old) throw new Error(`Unknown entity: ${entityId}`);
    const next: EntityState = {
      entityId,
      state: partial.state ?? old.state,
      attributes: { ...old.attributes, ...(partial.attributes ?? {}) },
    };
    if (!isRealChange(old, next)) return;
    this.states.set(entityId, next);
    const change: StateChange = {
      entityId,
      oldState: clone(old),
      newState: clone(next),
      cause,
      at: new Date().toISOString(),
    };
    for (const cb of [...this.callbacks]) cb(change);
  }

  async applyState(entityId: string, desired: EntityState): Promise<void> {
    await this.trigger(
      entityId,
      { state: desired.state, attributes: desired.attributes },
      "ghost",
    );
  }
}
