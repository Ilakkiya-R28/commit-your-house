import { describe, it, expect } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/index.js";
import type { StateChange } from "../adapters/types.js";

describe("SimulatorAdapter", () => {
  it("seeds the demo house", async () => {
    const states = await new SimulatorAdapter().getAllStates();
    expect(states).toEqual([
      { entityId: "light.crypt_kitchen", state: "off", attributes: { brightness: 0 } },
      { entityId: "light.attic", state: "off", attributes: { brightness: 0 } },
      { entityId: "light.seance_room", state: "off", attributes: { brightness: 0 } },
      { entityId: "climate.thermostat", state: "heat", attributes: { temperature: 20 } },
      { entityId: "lock.front_door", state: "locked", attributes: {} },
    ]);
  });

  it("emits a user change with merged attributes", async () => {
    const sim = new SimulatorAdapter();
    const got: StateChange[] = [];
    sim.onChange((c) => got.push(c));
    await sim.trigger("light.attic", { state: "on", attributes: { brightness: 100 } });
    expect(got).toHaveLength(1);
    expect(got[0].cause).toBe("user");
    expect(got[0].oldState?.state).toBe("off");
    expect(got[0].newState.attributes).toEqual({ brightness: 100 });
  });

  it("emits nothing for a no-op trigger", async () => {
    const sim = new SimulatorAdapter();
    const got: StateChange[] = [];
    sim.onChange((c) => got.push(c));
    await sim.trigger("light.attic", { state: "off" });
    await sim.trigger("light.attic", { attributes: { brightness: 0 } });
    expect(got).toHaveLength(0);
  });

  it("rejects unknown entities", async () => {
    const sim = new SimulatorAdapter();
    await expect(sim.trigger("light.nope", { state: "on" })).rejects.toThrow();
  });

  it("applyState emits cause ghost", async () => {
    const sim = new SimulatorAdapter();
    const got: StateChange[] = [];
    sim.onChange((c) => got.push(c));
    await sim.applyState("lock.front_door", {
      entityId: "lock.front_door",
      state: "unlocked",
      attributes: {},
    });
    expect(got).toHaveLength(1);
    expect(got[0].cause).toBe("ghost");
  });
});
