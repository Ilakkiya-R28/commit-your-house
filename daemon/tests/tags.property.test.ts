import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { uniqueTagName } from "../time-travel/tags.js";

// Feature: time-travel, Property 10: Tag name collisions resolve deterministically
// **Validates: Requirements 3.10**
describe("uniqueTagName property", () => {
  const baseArb = fc.stringMatching(/^[a-z0-9-]{1,20}$/);

  it("returns base if unused, else base-k for the smallest free k >= 2", async () => {
    await fc.assert(
      fc.asyncProperty(
        baseArb,
        fc.boolean(),
        fc.uniqueArray(fc.integer({ min: 2, max: 12 }), { maxLength: 10 }),
        fc.array(fc.stringMatching(/^[a-z0-9-]{1,24}$/), { maxLength: 10 }),
        async (base, baseTaken, suffixes, noise) => {
          const taken = new Set<string>(noise);
          taken.delete(base);
          if (baseTaken) taken.add(base);
          for (const k of suffixes) taken.add(`${base}-${k}`);

          const exists = async (c: string) => taken.has(c);
          const result = await uniqueTagName(base, exists);

          expect(taken.has(result)).toBe(false);
          if (!taken.has(base)) {
            expect(result).toBe(base);
          } else {
            let k = 2;
            while (taken.has(`${base}-${k}`)) k++;
            expect(result).toBe(`${base}-${k}`);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
