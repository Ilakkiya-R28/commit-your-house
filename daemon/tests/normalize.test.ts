import { describe, it, expect } from "vitest";
import { toStateChange, type RawHaEvent } from "../adapters/ha/normalize.js";

const ev = (old_state: any, new_state: any): RawHaEvent => ({
  data: { entity_id: "light.attic", old_state, new_state },
  context: { id: "ctx1", user_id: "u1" },
  time_fired: "2024-01-02T03:04:05.123456+00:00",
});

describe("toStateChange", () => {
  it("handles a new entity (old_state null)", () => {
    const r = toStateChange(ev(null, { entity_id: "light.attic", state: "on", attributes: { brightness: 5 } }))!;
    expect(r.change.oldState).toBeNull();
    expect(r.change.newState).toEqual({ entityId: "light.attic", state: "on", attributes: { brightness: 5 } });
    expect(r.contextId).toBe("ctx1");
    expect(r.userId).toBe("u1");
  });

  it("handles a state change", () => {
    const r = toStateChange(
      ev({ entity_id: "light.attic", state: "off", attributes: {} }, { entity_id: "light.attic", state: "on", attributes: {} }),
    )!;
    expect(r.change.oldState?.state).toBe("off");
    expect(r.change.newState.state).toBe("on");
  });

  it("handles an attribute-only change", () => {
    const r = toStateChange(
      ev(
        { entity_id: "light.attic", state: "on", attributes: { brightness: 1 } },
        { entity_id: "light.attic", state: "on", attributes: { brightness: 9 } },
      ),
    )!;
    expect(r.change.oldState?.attributes).toEqual({ brightness: 1 });
    expect(r.change.newState.attributes).toEqual({ brightness: 9 });
  });

  it("returns null for a removed entity", () => {
    expect(toStateChange(ev({ entity_id: "light.attic", state: "on", attributes: {} }, null))).toBeNull();
  });

  it("produces an ISO `at` and null ids when context is missing", () => {
    const e = ev(null, { entity_id: "light.attic", state: "on" });
    delete e.context;
    const r = toStateChange(e)!;
    expect(r.change.at).toBe("2024-01-02T03:04:05.123Z");
    expect(r.contextId).toBeNull();
    expect(r.userId).toBeNull();
    expect(r.change.newState.attributes).toEqual({});
  });
});
