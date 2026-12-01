import { describe, it, expect } from "vitest";
import { createSafetyPolicy } from "../safety/index.js";

describe("createSafetyPolicy", () => {
  it("protects default domains and not others", () => {
    const p = createSafetyPolicy();
    expect(p.isProtected("lock.front_door")).toBe(true);
    expect(p.isProtected("alarm_control_panel.home")).toBe(true);
    expect(p.isProtected("cover.garage")).toBe(true);
    expect(p.isProtected("light.attic")).toBe(false);
    expect(p.isProtected("climate.hall")).toBe(false);
  });

  it("adds custom protectedDomains while keeping defaults", () => {
    const p = createSafetyPolicy({ protectedDomains: ["climate"] });
    expect(p.isProtected("climate.hall")).toBe(true);
    expect(p.isProtected("lock.front_door")).toBe(true);
    expect(p.isProtected("light.attic")).toBe(false);
  });

  it("matches protectedEntityList by exact id only", () => {
    const p = createSafetyPolicy({ protectedEntityList: ["light.attic"] });
    expect(p.isProtected("light.attic")).toBe(true);
    expect(p.isProtected("light.attic2")).toBe(false);
    expect(p.isProtected("light.kitchen")).toBe(false);
  });

  it("gives the lock reason", () => {
    const p = createSafetyPolicy();
    expect(p.reasonFor("lock.front_door", "protected")).toBe(
      "I won't unlock your front door for you.",
    );
  });

  it("falls back to a generic reason for entity-list-only entities", () => {
    const p = createSafetyPolicy({ protectedEntityList: ["light.attic_lamp"] });
    expect(p.reasonFor("light.attic_lamp", "protected")).toBe(
      "I won't touch your attic lamp for you.",
    );
  });

  it("gives a non-empty unsupported reason containing the entity id", () => {
    const p = createSafetyPolicy();
    const r = p.reasonFor("light.gone", "unsupported");
    expect(r.length).toBeGreaterThan(0);
    expect(r).toContain("light.gone");
  });
});
