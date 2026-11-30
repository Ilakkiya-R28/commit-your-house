import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  ContextRegistry,
  detectCause,
  CONTEXT_TTL_MS,
} from "../adapters/shared/cause.js";

describe("detectCause", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns ghost for a registered context id", () => {
    const reg = new ContextRegistry();
    reg.add("ctx1");
    expect(detectCause({ id: "ctx1", user_id: null }, reg)).toBe("ghost");
  });

  it("ghost wins over user_id", () => {
    const reg = new ContextRegistry();
    reg.add("ctx1");
    expect(detectCause({ id: "ctx1", user_id: "u" }, reg)).toBe("ghost");
  });

  it("returns user for an unknown context with a user_id", () => {
    expect(detectCause({ id: "x", user_id: "u1" }, new ContextRegistry())).toBe(
      "user",
    );
  });

  it("returns automation for an unknown context without a user_id", () => {
    expect(
      detectCause({ id: "x", user_id: null }, new ContextRegistry()),
    ).toBe("automation");
  });

  it("expires registry entries at 60 s", () => {
    expect(CONTEXT_TTL_MS).toBe(60_000);
    const reg = new ContextRegistry();
    reg.add("ctx1");
    vi.advanceTimersByTime(59_999);
    expect(reg.has("ctx1")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(reg.has("ctx1")).toBe(false);
    expect(detectCause({ id: "ctx1", user_id: null }, reg)).toBe("automation");
  });
});
