import { describe, it, expect } from "vitest";
import {
  SCENE_NAME_PATTERN,
  rewindTagBase,
  sceneTagName,
  uniqueTagName,
} from "../time-travel/tags.js";

describe("rewindTagBase", () => {
  it("formats first 7 sha chars and UTC timestamp", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const now = new Date(Date.UTC(2024, 0, 5, 3, 4, 5, 6));
    expect(rewindTagBase(sha, now)).toBe("rewind-0123456-20240105T030405006Z");
  });
});

describe("SCENE_NAME_PATTERN", () => {
  it.each(["a", "movie-night", "a".repeat(64), "123", "0-9"])(
    "accepts %s",
    (s) => {
      expect(SCENE_NAME_PATTERN.test(s)).toBe(true);
    },
  );

  it.each(["", "a".repeat(65), "Movie", "a_b", "a b", "a/b"])(
    "rejects %j",
    (s) => {
      expect(SCENE_NAME_PATTERN.test(s)).toBe(false);
    },
  );
});

describe("sceneTagName", () => {
  it("prefixes with scene/", () => {
    expect(sceneTagName("movie-night")).toBe("scene/movie-night");
  });
});

describe("uniqueTagName", () => {
  const run = (taken: string[]) =>
    uniqueTagName("base", async (c) => taken.includes(c));

  it("returns base when free", async () => {
    expect(await run([])).toBe("base");
  });
  it("returns base-2 when base taken", async () => {
    expect(await run(["base"])).toBe("base-2");
  });
  it("returns base-3 when base and base-2 taken", async () => {
    expect(await run(["base", "base-2"])).toBe("base-3");
  });
});
