import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { SimulatorAdapter, DEMO_HOUSE } from "../adapters/simulator/index.js";
import type { StateChange } from "../adapters/types.js";

const step = fc.record({
  entityId: fc.constantFrom(...DEMO_HOUSE.map((e) => e.entityId)),
  state: fc.option(fc.constantFrom("on", "off", "heat", "locked", "unlocked"), {
    nil: undefined,
  }),
  attributes: fc.option(
    fc.record(
      {
        brightness: fc.integer({ min: 0, max: 3 }),
        temperature: fc.integer({ min: 18, max: 20 }),
      },
      { requiredKeys: [] },
    ),
    { nil: undefined },
  ),
});

describe("SimulatorAdapter properties", () => {
  /**
   * **Validates: Requirements 5.4, 5.5, 5.6**
   */
  it("matches a reference model in count, order, and old != new", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 40 }), async (steps) => {
        const sim = new SimulatorAdapter();
        const got: StateChange[] = [];
        sim.onChange((c) => got.push(c));

        // Reference model: plain objects, JSON comparison with sorted keys.
        const model: Record<string, { state: string; attrs: Record<string, unknown> }> = {};
        for (const e of DEMO_HOUSE) {
          model[e.entityId] = { state: e.state, attrs: { ...e.attributes } };
        }
        const norm = (m: { state: string; attrs: Record<string, unknown> }) =>
          JSON.stringify([
            m.state,
            Object.keys(m.attrs)
              .sort()
              .map((k) => [k, m.attrs[k]]),
          ]);
        const expected: string[] = [];

        for (const s of steps) {
          const cur = model[s.entityId];
          const next = {
            state: s.state ?? cur.state,
            attrs: { ...cur.attrs, ...(s.attributes ?? {}) },
          };
          if (norm(cur) !== norm(next)) {
            expected.push(s.entityId);
            model[s.entityId] = next;
          }
          await sim.trigger(s.entityId, { state: s.state, attributes: s.attributes });
        }

        expect(got.length).toBe(expected.length);
        expect(got.map((c) => c.entityId)).toEqual(expected);
        for (const c of got) {
          expect(c.oldState).not.toBeNull();
          const o = c.oldState!;
          expect(
            JSON.stringify([o.state, Object.entries(o.attributes).sort()]),
          ).not.toBe(
            JSON.stringify([
              c.newState.state,
              Object.entries(c.newState.attributes).sort(),
            ]),
          );
        }
      }),
      { numRuns: 100 },
    );
  });
});
