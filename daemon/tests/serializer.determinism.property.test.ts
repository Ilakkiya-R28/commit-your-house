import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { serializeEntity } from "../commit-engine/serializer.js";
import type { EntityState } from "../adapters/types.js";

const entityState: fc.Arbitrary<EntityState> = fc.record({
  entityId: fc.string(),
  state: fc.string(),
  attributes: fc.dictionary(fc.string(), fc.jsonValue()),
});

const volatileList = fc.array(
  fc.oneof(
    fc.constantFrom("last_changed", "last_updated", "context", "brightness"),
    fc.string(),
  ),
  { maxLength: 6 },
);

describe("serializeEntity properties", () => {
  /**
   * Feature: commit-engine, Property 2: serialization determinism
   * **Validates: Requirements 2.6**
   */
  it("produces byte-identical output for repeated calls on the same input", () => {
    fc.assert(
      fc.property(entityState, volatileList, (e, volatile) => {
        const first = serializeEntity(e, volatile);
        const second = serializeEntity(e, volatile);
        expect(second).toBe(first);
      }),
      { numRuns: 100 },
    );
  });
});
