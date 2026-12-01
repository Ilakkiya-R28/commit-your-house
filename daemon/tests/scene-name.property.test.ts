import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { SCENE_NAME_PATTERN } from "../time-travel/tags.js";

// Feature: time-travel, Property 9: Scene naming and sha validation reject invalid input
// **Validates: Requirements 4.2**
describe("SCENE_NAME_PATTERN property", () => {
  const validChar = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-".split(""));

  it("accepts every string of 1..64 chars from [a-z0-9-]", () => {
    fc.assert(
      fc.property(
        fc.array(validChar, { minLength: 1, maxLength: 64 }).map((a) => a.join("")),
        (s) => {
          expect(SCENE_NAME_PATTERN.test(s)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("rejects the empty string", () => {
    expect(SCENE_NAME_PATTERN.test("")).toBe(false);
  });

  it("rejects strings longer than 64 chars", () => {
    fc.assert(
      fc.property(
        fc.array(validChar, { minLength: 65, maxLength: 200 }).map((a) => a.join("")),
        (s) => {
          expect(SCENE_NAME_PATTERN.test(s)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("rejects strings containing any char outside [a-z0-9-]", () => {
    const invalidChar = fc
      .string({ minLength: 1, maxLength: 1, unit: "binary" })
      .filter((c) => !/^[a-z0-9-]$/.test(c));
    fc.assert(
      fc.property(
        fc.array(validChar, { maxLength: 30 }).map((a) => a.join("")),
        invalidChar,
        fc.array(validChar, { maxLength: 30 }).map((a) => a.join("")),
        (pre, bad, post) => {
          expect(SCENE_NAME_PATTERN.test(pre + bad + post)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
