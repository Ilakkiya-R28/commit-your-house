import { describe, it, expect } from "vitest";
import { redact } from "../adapters/shared/redact.js";

describe("redact", () => {
  it("replaces multiple occurrences", () => {
    expect(redact("abc123 and abc123 again abc123", "abc123")).toBe(
      "*** and *** again ***",
    );
  });

  it("returns text unchanged when the token is absent", () => {
    expect(redact("nothing secret here", "tok")).toBe("nothing secret here");
  });

  it("returns text unchanged for an empty token", () => {
    expect(redact("some text", "")).toBe("some text");
  });

  it("treats regex-special characters literally", () => {
    expect(redact("key a.b*c+(d) end", "a.b*c+(d)")).toBe("key *** end");
    expect(redact("axb", "a.b")).toBe("axb");
  });
});
