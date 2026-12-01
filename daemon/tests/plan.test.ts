import { describe, it, expect } from "vitest";
import { createSafetyPolicy } from "../safety/index.js";
import { buildPlan, classifyAction } from "../time-travel/plan.js";
import type { EntityState } from "../adapters/types.js";

const safety = createSafetyPolicy();
const st = (
  entityId: string,
  state: string,
  attributes: Record<string, unknown> = {},
): EntityState => ({ entityId, state, attributes });

describe("classifyAction", () => {
  it("marks a null `from` as unsupported with a reason", () => {
    const to = st("light.a", "on");
    expect(classifyAction("light.a", null, to, safety)).toEqual({
      entityId: "light.a",
      from: null,
      to,
      status: "unsupported",
      reason: safety.reasonFor("light.a", "unsupported"),
    });
  });

  it("marks a null `to` as unsupported with a reason", () => {
    const from = st("light.a", "on");
    const a = classifyAction("light.a", from, null, safety);
    expect(a.status).toBe("unsupported");
    expect(a.from).toBe(from);
    expect(a.to).toBeNull();
    expect(a.reason).toBe(safety.reasonFor("light.a", "unsupported"));
  });

  it("marks protected entities as needs_approval with the protected reason", () => {
    const from = st("lock.front_door", "locked");
    const to = st("lock.front_door", "unlocked");
    expect(classifyAction("lock.front_door", from, to, safety)).toEqual({
      entityId: "lock.front_door",
      from,
      to,
      status: "needs_approval",
      reason: "I won't unlock your front door for you.",
    });
  });

  it("marks normal entities as will_apply with no reason", () => {
    const from = st("light.a", "off");
    const to = st("light.a", "on");
    const a = classifyAction("light.a", from, to, safety);
    expect(a).toEqual({ entityId: "light.a", from, to, status: "will_apply" });
    expect("reason" in a).toBe(false);
  });
});

describe("buildPlan", () => {
  it("sorts ascending by entityId and maps before->to, after->from", () => {
    const entries = [
      { entityId: "light.c", before: st("light.c", "on"), after: st("light.c", "off") },
      { entityId: "light.a", before: st("light.a", "on"), after: st("light.a", "off") },
      { entityId: "climate.z", before: st("climate.z", "heat"), after: st("climate.z", "off") },
      { entityId: "light.b", before: st("light.b", "on"), after: st("light.b", "off") },
    ];
    const plan = buildPlan(entries, safety);
    expect(plan.map((p) => p.entityId)).toEqual([
      "climate.z",
      "light.a",
      "light.b",
      "light.c",
    ]);
    expect(plan[1]).toEqual({
      entityId: "light.a",
      from: st("light.a", "off"),
      to: st("light.a", "on"),
      status: "will_apply",
    });
  });

  it("omits equal entities, ignoring attribute key order", () => {
    const entries = [
      {
        entityId: "light.same",
        before: st("light.same", "on", { brightness: 5, nested: { x: 1, y: 2 } }),
        after: st("light.same", "on", { nested: { y: 2, x: 1 }, brightness: 5 }),
      },
      { entityId: "light.diff", before: st("light.diff", "on"), after: st("light.diff", "off") },
    ];
    expect(buildPlan(entries, safety).map((p) => p.entityId)).toEqual(["light.diff"]);
  });

  it("yields an empty plan for empty entries", () => {
    expect(buildPlan([], safety)).toEqual([]);
  });
});
