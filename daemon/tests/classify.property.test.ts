import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { createSafetyPolicy } from "../safety/index.js";
import { classifyAction } from "../time-travel/plan.js";
import type { EntityState } from "../adapters/types.js";

const DEFAULTS = ["lock", "alarm_control_panel", "cover"];

const ident = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/);
const domainArb = fc.oneof(fc.constantFrom(...DEFAULTS, "light", "climate", "switch"), ident);
const entityIdArb = fc.tuple(domainArb, ident).map(([d, o]) => `${d}.${o}`);

const optionsArb = fc.option(
  fc.record(
    {
      protectedDomains: fc.array(domainArb, { maxLength: 4 }),
      protectedEntityList: fc.array(entityIdArb, { maxLength: 4 }),
    },
    { requiredKeys: [] },
  ),
  { nil: undefined },
);

const stateArb: fc.Arbitrary<EntityState> = fc.record({
  state: fc.string({ maxLength: 8 }),
  attributes: fc.dictionary(ident, fc.oneof(fc.string({ maxLength: 8 }), fc.integer(), fc.boolean())),
}) as fc.Arbitrary<EntityState>;

const maybeStateArb = fc.option(stateArb, { nil: null });

const runs = { numRuns: 100 };

describe("Feature: time-travel, Property 2: Protected entities are never auto-applied (classifyAction)", () => {
  it("protected entities with both sides present need approval with a non-empty reason", () => {
    fc.assert(
      fc.property(entityIdArb, optionsArb, stateArb, stateArb, (id, opts, from, to) => {
        const safety = createSafetyPolicy(opts);
        fc.pre(safety.isProtected(id));
        const action = classifyAction(id, from, to, safety);
        expect(action.status).not.toBe("will_apply");
        expect(action.status).toBe("needs_approval");
        expect(action.reason?.trim().length ?? 0).toBeGreaterThan(0);
      }),
      runs,
    );
  });

  it("default-domain entities are always needs_approval", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DEFAULTS),
        ident,
        optionsArb,
        stateArb,
        stateArb,
        (d, o, opts, from, to) => {
          const action = classifyAction(`${d}.${o}`, from, to, createSafetyPolicy(opts));
          expect(action.status).toBe("needs_approval");
        },
      ),
      runs,
    );
  });

  it("unsupported (either side null) always has a non-empty reason", () => {
    fc.assert(
      fc.property(
        entityIdArb,
        optionsArb,
        maybeStateArb,
        maybeStateArb,
        (id, opts, from, to) => {
          fc.pre(from === null || to === null);
          const action = classifyAction(id, from, to, createSafetyPolicy(opts));
          expect(action.status).toBe("unsupported");
          expect(action.reason?.trim().length ?? 0).toBeGreaterThan(0);
        },
      ),
      runs,
    );
  });

  it("non-protected entities with both sides present will_apply", () => {
    fc.assert(
      fc.property(entityIdArb, optionsArb, stateArb, stateArb, (id, opts, from, to) => {
        const safety = createSafetyPolicy(opts);
        fc.pre(!safety.isProtected(id));
        expect(classifyAction(id, from, to, safety).status).toBe("will_apply");
      }),
      runs,
    );
  });
});
