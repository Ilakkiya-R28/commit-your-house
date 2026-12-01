import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { createSafetyPolicy } from "../safety/index.js";

const DEFAULTS = ["lock", "alarm_control_panel", "cover"];

const ident = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/);
const domainArb = fc.oneof(fc.constantFrom(...DEFAULTS, "light", "climate", "switch"), ident);
const entityIdArb = fc.tuple(domainArb, ident).map(([d, o]) => `${d}.${o}`);
const defaultEntityArb = fc
  .tuple(fc.constantFrom(...DEFAULTS), ident)
  .map(([d, o]) => `${d}.${o}`);

const optionsArb = fc.record(
  {
    protectedDomains: fc.array(domainArb, { maxLength: 4 }),
    protectedEntityList: fc.array(entityIdArb, { maxLength: 4 }),
  },
  { requiredKeys: [] },
);

const runs = { numRuns: 100 };

describe("Feature: time-travel, Property 2: Protected entities are never auto-applied (classification)", () => {
  it("default domains are protected under any config, and with no config", () => {
    fc.assert(
      fc.property(defaultEntityArb, fc.option(optionsArb, { nil: undefined }), (id, opts) => {
        expect(createSafetyPolicy(opts).isProtected(id)).toBe(true);
        expect(createSafetyPolicy().isProtected(id)).toBe(true);
      }),
      runs,
    );
  });

  it("custom domains and listed entities are protected in addition to defaults", () => {
    fc.assert(
      fc.property(optionsArb, entityIdArb, defaultEntityArb, (opts, id, defId) => {
        const p = createSafetyPolicy(opts);
        for (const d of opts.protectedDomains ?? []) {
          expect(p.isProtected(`${d}.${id.split(".")[1]}`)).toBe(true);
        }
        for (const e of opts.protectedEntityList ?? []) {
          expect(p.isProtected(e)).toBe(true);
        }
        expect(p.isProtected(defId)).toBe(true);
      }),
      runs,
    );
  });

  it("with no config only default domains are protected", () => {
    fc.assert(
      fc.property(entityIdArb, (id) => {
        const domain = id.split(".")[0];
        expect(createSafetyPolicy().isProtected(id)).toBe(DEFAULTS.includes(domain));
        expect(createSafetyPolicy({}).isProtected(id)).toBe(DEFAULTS.includes(domain));
      }),
      runs,
    );
  });

  it("isProtected is exactly default domains + custom domains + listed entities", () => {
    fc.assert(
      fc.property(optionsArb, entityIdArb, (opts, id) => {
        const domains = new Set([...DEFAULTS, ...(opts.protectedDomains ?? [])]);
        const expected =
          domains.has(id.split(".")[0]) || (opts.protectedEntityList ?? []).includes(id);
        expect(createSafetyPolicy(opts).isProtected(id)).toBe(expected);
      }),
      runs,
    );
  });

  it("reasonFor(entityId, 'protected') is always non-empty", () => {
    fc.assert(
      fc.property(entityIdArb, fc.option(optionsArb, { nil: undefined }), (id, opts) => {
        const reason = createSafetyPolicy(opts).reasonFor(id, "protected");
        expect(reason.trim().length).toBeGreaterThan(0);
      }),
      runs,
    );
  });
});
