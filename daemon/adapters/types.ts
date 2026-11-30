export interface EntityState {
  entityId: string;
  state: string;
  attributes: Record<string, unknown>;
}

export interface StateChange {
  entityId: string;
  oldState: EntityState | null;
  newState: EntityState;
  cause: "user" | "automation" | "ghost";
  at: string;
}

export interface DeviceAdapter {
  getAllStates(): Promise<EntityState[]>;
  onChange(cb: (c: StateChange) => void): void;
  applyState(entityId: string, desired: EntityState): Promise<void>;
}
