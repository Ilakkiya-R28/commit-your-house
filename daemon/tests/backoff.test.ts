import { describe, it, expect } from "vitest";
import { nextDelay } from "../adapters/ha/backoff.js";

describe("nextDelay", () => {
  it("doubles from 1000 ms with no jitter", () => {
    expect([0, 1, 2, 3].map((a) => nextDelay(a, () => 0))).toEqual([1000, 2000, 4000, 8000]);
  });

  it("caps at 30000 ms", () => {
    expect(nextDelay(5, () => 0)).toBe(30000);
    expect(nextDelay(50, () => 0)).toBe(30000);
  });

  it("adds at most 20% jitter", () => {
    expect(nextDelay(2, () => 1)).toBeCloseTo(4800);
    for (let a = 0; a < 12; a++) {
      const base = Math.min(30000, 1000 * 2 ** a);
      const d = nextDelay(a);
      expect(d).toBeGreaterThanOrEqual(base);
      expect(d).toBeLessThanOrEqual(base * 1.2);
    }
  });
});
