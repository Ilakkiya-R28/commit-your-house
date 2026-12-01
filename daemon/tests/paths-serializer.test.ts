import { describe, it, expect } from "vitest";
import { entityIdToPath } from "../commit-engine/paths.js";
import {
  DEFAULT_VOLATILE_ATTRIBUTES,
  parseEntityFile,
  serializeEntity,
  stripVolatile,
} from "../commit-engine/serializer.js";

describe("entityIdToPath", () => {
  it("maps valid ids to house/<domain>/<object_id>.json", () => {
    expect(entityIdToPath("light.attic")).toBe("house/light/attic.json");
    expect(entityIdToPath("sensor.temp_1")).toBe("house/sensor/temp_1.json");
    expect(entityIdToPath("a.b")).toBe("house/a/b.json");
  });

  it("accepts parts of exactly 255 characters", () => {
    const part = "a".repeat(255);
    expect(entityIdToPath(`${part}.${part}`)).toBe(
      `house/${part}/${part}.json`,
    );
  });

  it("rejects parts longer than 255 characters", () => {
    const long = "a".repeat(256);
    expect(entityIdToPath(`${long}.x`)).toBeNull();
    expect(entityIdToPath(`x.${long}`)).toBeNull();
  });

  it.each([
    ["empty string", ""],
    ["no period", "light"],
    ["two periods", "light.a.b"],
    ["empty domain", ".attic"],
    ["empty object id", "light."],
    ["uppercase", "Light.attic"],
    ["hyphen", "light.at-tic"],
    ["space", "light.at tic"],
    ["slash", "light.../x"],
    ["traversal", "../etc.passwd"],
    ["trailing newline", "light.attic\n"],
  ])("rejects invalid id: %s", (_name, id) => {
    expect(entityIdToPath(id)).toBeNull();
  });
});

describe("stripVolatile", () => {
  it("removes listed top-level keys and does not mutate the input", () => {
    const attrs = { a: 1, b: 2, c: { b: 3 } };
    expect(stripVolatile(attrs, ["b"])).toEqual({ a: 1, c: { b: 3 } });
    expect(attrs).toEqual({ a: 1, b: 2, c: { b: 3 } });
  });

  it("removes nothing for an empty list", () => {
    expect(stripVolatile({ a: 1, b: 2 }, [])).toEqual({ a: 1, b: 2 });
  });
});

describe("serializeEntity", () => {
  const entity = {
    entityId: "light.attic",
    state: "on",
    attributes: {
      z: 1,
      brightness: 80,
      nested: { b: [3, 1], a: null },
      last_changed: "2024-01-01T00:00:00Z",
      last_updated: "2024-01-01T00:00:01Z",
      context: { id: "abc" },
    },
  };

  const expectedDefault =
    [
      "{",
      '  "attributes": {',
      '    "brightness": 80,',
      '    "nested": {',
      '      "a": null,',
      '      "b": [',
      "        3,",
      "        1",
      "      ]",
      "    },",
      '    "z": 1',
      "  },",
      '  "entityId": "light.attic",',
      '  "state": "on"',
      "}",
    ].join("\n") + "\n";

  it("produces exact canonical text with the default volatile list", () => {
    expect(serializeEntity(entity, [...DEFAULT_VOLATILE_ATTRIBUTES], "")).toBe(
      expectedDefault,
    );
  });

  it("uses LF only and exactly one trailing newline", () => {
    const text = serializeEntity(entity, [...DEFAULT_VOLATILE_ATTRIBUTES], "");
    expect(text).not.toContain("\r");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
  });

  it("has exactly the top-level keys entityId, state, attributes", () => {
    const parsed = JSON.parse(
      serializeEntity(entity, [...DEFAULT_VOLATILE_ATTRIBUTES], ""),
    );
    expect(Object.keys(parsed)).toEqual(["attributes", "entityId", "state"]);
  });

  it("removes only the attributes in a custom volatile list", () => {
    const parsed = parseEntityFile(serializeEntity(entity, ["z", "nested"], ""));
    expect(Object.keys(parsed.attributes).sort()).toEqual([
      "brightness",
      "context",
      "last_changed",
      "last_updated",
    ]);
  });

  it("removes nothing for an empty volatile list", () => {
    const parsed = parseEntityFile(serializeEntity(entity, [], ""));
    expect(parsed.attributes).toEqual(entity.attributes);
  });

  it("writes empty attributes as {}", () => {
    expect(
      serializeEntity(
        { entityId: "switch.x", state: "off", attributes: {} },
        [],
        "",
      ),
    ).toBe(
      '{\n  "attributes": {},\n  "entityId": "switch.x",\n  "state": "off"\n}\n',
    );
  });

  it("writes empty arrays as []", () => {
    const text = serializeEntity(
      { entityId: "switch.x", state: "off", attributes: { l: [] } },
      [],
      "",
    );
    expect(text).toContain('"l": []');
  });

  it("sorts keys by Unicode code point, not UTF-16 code unit", () => {
    const text = serializeEntity(
      {
        entityId: "switch.x",
        state: "off",
        attributes: { "\u{1F600}": 1, "\uFFFF": 2 },
      },
      [],
      "",
    );
    expect(text.indexOf("\uFFFF")).toBeLessThan(text.indexOf("\u{1F600}"));
  });

  it("does not depend on attribute insertion order", () => {
    const a = serializeEntity(
      { entityId: "a.b", state: "s", attributes: { x: 1, y: 2 } },
      [],
      "",
    );
    const b = serializeEntity(
      { entityId: "a.b", state: "s", attributes: { y: 2, x: 1 } },
      [],
      "",
    );
    expect(a).toBe(b);
  });

  it("replaces top-level attribute values equal to a non-empty token", () => {
    const text = serializeEntity(
      {
        entityId: "a.b",
        state: "s",
        attributes: { secret: "tok123", other: "keep", nested: { s: "tok123" } },
      },
      [],
      "tok123",
    );
    const parsed = parseEntityFile(text);
    expect(parsed.attributes.secret).toBe("[redacted]");
    expect(parsed.attributes.other).toBe("keep");
    expect(parsed.attributes.nested).toEqual({ s: "tok123" });
  });

  it("does not redact empty-string values when the token is empty", () => {
    const text = serializeEntity(
      { entityId: "a.b", state: "s", attributes: { e: "" } },
      [],
      "",
    );
    expect(parseEntityFile(text).attributes.e).toBe("");
  });
});

describe("parseEntityFile", () => {
  it("round-trips serialized output", () => {
    const e = {
      entityId: "light.attic",
      state: "on",
      attributes: { brightness: 80, tags: ["a", "b"] },
    };
    expect(parseEntityFile(serializeEntity(e, [], ""))).toEqual(e);
  });

  it("throws on non-object, bad entityId/state, and bad attributes", () => {
    expect(() => parseEntityFile("[]")).toThrow();
    expect(() => parseEntityFile("null")).toThrow();
    expect(() =>
      parseEntityFile('{"entityId":1,"state":"x","attributes":{}}'),
    ).toThrow();
    expect(() =>
      parseEntityFile('{"entityId":"a.b","state":"x","attributes":[]}'),
    ).toThrow();
    expect(() => parseEntityFile("not json")).toThrow();
  });
});
