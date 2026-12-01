import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { createSafetyPolicy } from "../safety/index.js";
import { buildPlan } from "../time-travel/plan.js";
import type { EntityState } from "../adapters/types.js";

const safety = createSafetyPolicy();

const ID_POOL = [
  "light.a",
  "light.b",
  "switch.c",
  "sensor.d",
  "climate.e",
  "lock.front_door",
  "cover.f",
  "fan.g",
];

const attrsArb = fc.dictionary(
  fc.constantFrom("brightness", "color", "mode", "temp", "label"),
  fc.oneof(fc.integer({ min: 0, max: 5 }), fc.constantFrom("x", "y"), fc.boolean()),
  { maxKeys: 4 },
);
const stateArb = fc.constantFrom("on", "off", "heat", "locked", "unlocked");

/** Same attributes with keys inserted in reverse order. */
function reorder(attrs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(attrs).reverse()) out[k] = attrs[k];
  return out;
}

type Presence = "both-same" | "both-free" | "target-only" | "head-only" | "neither";

const slotArb = fc.record({
  presence: fc.constantFrom<Presence>("both-same", "both-free", "target-only", "head-only", "neither"),
  targetState: stateArb,
  targetAttrs: attrsArb,
  headState: stateArb,
  headAttrs: attrsArb,
});

function sameUnderEquality(a: EntityState, b: EntityState): boolean {
  return a.state === b.state && JSON.stringify(sortKeys(a.attributes)) === JSON.stringify(sortKeys(b.attributes));
}
function sortKeys(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
}

describe("Property 1: Plan construction matches diff shape", () => {
  it("**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.7**", () => {
    fc.assert(
      fc.property(fc.array(slotArb, { minLength: ID_POOL.length, maxLength: ID_POOL.length }), (slots) => {
        const target = new Map<string, EntityState>();
        const head = new Map<string, EntityState>();
        ID_POOL.forEach((id, i) => {
          const s = slots[i];
          const t: EntityState = { entityId: id, state: s.targetState, attributes: s.targetAttrs };
          const h: EntityState =
            s.presence === "both-same"
              ? { entityId: id, state: s.targetState, attributes: reorder(s.targetAttrs) }
              : { entityId: id, state: s.headState, attributes: s.headAttrs };
          if (s.presence !== "head-only" && s.presence !== "neither") target.set(id, t);
          if (s.presence !== "target-only" && s.presence !== "neither") head.set(id, h);
        });

        // diffStates-shaped entries: before = target, after = HEAD; only missing or differing.
        const entries: Array<{ entityId: string; before: EntityState | null; after: EntityState | null }> = [];
        const expectedIds: string[] = [];
        for (const id of [...ID_POOL].reverse()) {
          const before = target.get(id) ?? null;
          const after = head.get(id) ?? null;
          if (before === null && after === null) continue;
          if (before && after && sameUnderEquality(before, after)) continue;
          entries.push({ entityId: id, before, after });
          expectedIds.push(id);
        }
        expectedIds.sort();

        const plan = buildPlan(entries, safety);

        // One action per differing/missing entity, none for equal; sorted ascending.
        expect(plan.map((a) => a.entityId)).toEqual(expectedIds);

        for (const a of plan) {
          const t = target.get(a.entityId) ?? null;
          const h = head.get(a.entityId) ?? null;
          expect(a.from).toBe(h);
          expect(a.to).toBe(t);
          if (h !== null && t === null) {
            expect(a.to).toBeNull();
            expect(a.status).toBe("unsupported");
          }
          if (t !== null && h === null) {
            expect(a.from).toBeNull();
            expect(a.status).toBe("unsupported");
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
