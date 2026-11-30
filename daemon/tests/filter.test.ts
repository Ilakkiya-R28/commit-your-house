import { describe, it, expect } from "vitest";
import {
  DEFAULT_NOISY_DOMAINS,
  isNoisy,
  isRealChange,
} from "../adapters/shared/filter.js";
import type { EntityState } from "../adapters/types.js";

const mk = (
  state: string,
  attributes: Record<string, unknown> = {},
  entityId = "light.attic",
): EntityState => ({ entityId, state, attributes });

describe("isRealChange", () => {
  it("drops events where state and attributes are equal", () => {
    expect(isRealChange(mk("on", { a: 1 }), mk("on", { a: 1 }))).toBe(false);
  });

  it("passes events where state differs", () => {
    expect(isRealChange(mk("off"), mk("on"))).toBe(true);
  });

  it("passes events where attributes differ", () => {
    expect(isRealChange(mk("on", { a: 1 }), mk("on", { a: 2 }))).toBe(true);
  });

  it("ignores attribute key order", () => {
    expect(
      isRealChange(
        mk("on", { a: 1, b: { x: 1, y: 2 } }),
        mk("on", { b: { y: 2, x: 1 }, a: 1 }),
      ),
    ).toBe(false);
  });

  it("treats a null old state as a real change", () => {
    expect(isRealChange(null, mk("on"))).toBe(true);
  });
});

describe("isNoisy", () => {
  it.each(DEFAULT_NOISY_DOMAINS.map((d) => [d]))(
    "default noisy domain %s is noisy",
    (domain) => {
      expect(isNoisy(`${domain}.something`)).toBe(true);
    },
  );

  it("covers the expected default domains", () => {
    expect([...DEFAULT_NOISY_DOMAINS].sort()).toEqual(
      ["device_tracker", "person", "sun", "update", "weather"].sort(),
    );
  });

  it("does not flag a normal entity", () => {
    expect(isNoisy("light.attic")).toBe(false);
  });

  it("uses a custom noisy list instead of the defaults", () => {
    expect(isNoisy("switch.crypt", ["switch"])).toBe(true);
    expect(isNoisy("sun.sun", ["switch"])).toBe(false);
  });
});
