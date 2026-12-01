import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { serializeEntity, parseEntityFile } from "../commit-engine/serializer.js";
import { entityIdToPath } from "../commit-engine/paths.js";
import type { EntityState } from "../adapters/types.js";

// JSON-representable values (no NaN/Infinity/-0, which JSON cannot round-trip).
const jsonScalar = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n)),
  fc.string({ unit: "binary" }),
);
const jsonValue = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    jsonScalar,
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(fc.string({ maxLength: 8 }), tie("value"), { maxKeys: 4 }),
  ),
})).value;

const volatileKeys = ["last_changed", "last_updated", "context", "a", "b", "brightness"];

const entityState: fc.Arbitrary<EntityState> = fc.record({
  entityId: fc
    .tuple(fc.stringMatching(/^[a-z0-9_]{1,12}$/), fc.stringMatching(/^[a-z0-9_]{1,12}$/))
    .map(([d, o]) => `${d}.${o}`),
  state: fc.string({ unit: "binary", maxLength: 20 }),
  attributes: fc.dictionary(
    fc.oneof(fc.constantFrom(...volatileKeys), fc.string({ maxLength: 8 })),
    jsonValue,
    { maxKeys: 8 },
  ),
});

const volatileList = fc.array(fc.constantFrom(...volatileKeys, "unrelated"), { maxLength: 6 });

describe("serializer properties", () => {
  /**
   * Feature: commit-engine, Property 1: serialization round-trip
   * **Validates: Requirements 2.6, 2.7**
   */
  it("parseEntityFile(serializeEntity(e, v)) equals e with v stripped from attributes", () => {
    fc.assert(
      fc.property(entityState, volatileList, (e, v) => {
        const drop = new Set(v);
        const expectedAttrs: Record<string, unknown> = {};
        for (const k of Object.keys(e.attributes)) {
          if (!drop.has(k)) {
            Object.defineProperty(expectedAttrs, k, {
              value: e.attributes[k],
              enumerable: true,
              writable: true,
              configurable: true,
            });
          }
        }
        const expected: EntityState = {
          entityId: e.entityId,
          state: e.state,
          attributes: expectedAttrs,
        };
        // Empty token: redaction disabled, independent of process.env.HA_TOKEN.
        const text = serializeEntity(e, v, "");
        expect(parseEntityFile(text)).toEqual(expected);
        // The entity's path is derivable from the same id (paths.ts).
        expect(entityIdToPath(e.entityId)).toBe(
          `house/${e.entityId.replace(".", "/")}.json`,
        );
      }),
      { numRuns: 200 },
    );
  });
});
