import { describe, it, expect } from "vitest";
import {
  formatInitialSnapshotMessage,
  formatMessage,
} from "../commit-engine/message.js";
import type { StateChange } from "../adapters/types.js";

function change(
  entityId: string,
  oldState: string | null,
  newState: string,
  opts: {
    cause?: StateChange["cause"];
    at?: string;
    room?: string;
  } = {},
): StateChange {
  const attributes: Record<string, unknown> = opts.room
    ? { room: opts.room }
    : {};
  return {
    entityId,
    oldState:
      oldState === null ? null : { entityId, state: oldState, attributes: {} },
    newState: { entityId, state: newState, attributes },
    cause: opts.cause ?? "user",
    at: opts.at ?? "2024-01-02T03:04:05.006Z",
  };
}

describe("formatMessage subject", () => {
  it("formats a single entity subject", () => {
    expect(formatMessage([change("light.attic", "off", "on")])).toBe(
      "light.attic: off -> on\n\nCause: user\nAt: 2024-01-02T03:04:05.006Z",
    );
  });

  it("renders null oldState as none", () => {
    const msg = formatMessage([change("light.attic", null, "on")]);
    expect(msg.split("\n")[0]).toBe("light.attic: none -> on");
  });

  it("formats a multi-entity subject", () => {
    const msg = formatMessage([
      change("light.a", "off", "on"),
      change("light.b", "on", "off"),
    ]);
    expect(msg.split("\n")[0]).toBe("2 changes: light.a, light.b");
  });

  it("lists up to 5 ids without truncation", () => {
    const changes = ["a", "b", "c", "d", "e"].map((n) =>
      change(`light.${n}`, "off", "on"),
    );
    expect(formatMessage(changes).split("\n")[0]).toBe(
      "5 changes: light.a, light.b, light.c, light.d, light.e",
    );
  });

  it("truncates beyond 5 ids with +k more", () => {
    const changes = ["a", "b", "c", "d", "e", "f", "g"].map((n) =>
      change(`light.${n}`, "off", "on"),
    );
    expect(formatMessage(changes).split("\n")[0]).toBe(
      "7 changes: light.a, light.b, light.c, light.d, light.e, +2 more",
    );
  });

  it("counts an entity changed twice once, using its last change", () => {
    const msg = formatMessage([
      change("light.a", "off", "on"),
      change("light.a", "on", "dim"),
    ]);
    expect(msg.split("\n")[0]).toBe("light.a: on -> dim");
  });
});

describe("formatMessage trailers", () => {
  it("uses ghost when all causes are ghost", () => {
    const msg = formatMessage([
      change("light.a", "off", "on", { cause: "ghost" }),
      change("light.b", "off", "on", { cause: "ghost" }),
    ]);
    expect(msg).toContain("\nCause: ghost\n");
  });

  it("uses the single non-ghost cause when all causes match", () => {
    const msg = formatMessage([
      change("light.a", "off", "on", { cause: "automation" }),
      change("light.b", "off", "on", { cause: "automation" }),
    ]);
    expect(msg).toContain("\nCause: automation\n");
  });

  it("uses mixed when causes differ", () => {
    const msg = formatMessage([
      change("light.a", "off", "on", { cause: "user" }),
      change("light.b", "off", "on", { cause: "ghost" }),
    ]);
    expect(msg).toContain("\nCause: mixed\n");
  });

  it("omits Room when no change has a room", () => {
    expect(formatMessage([change("light.a", "off", "on")])).not.toContain(
      "Room:",
    );
  });

  it("lists distinct rooms separated by ', ' in the order Cause, Room, At", () => {
    const msg = formatMessage([
      change("light.a", "off", "on", { room: "attic" }),
      change("light.b", "off", "on", { room: "kitchen" }),
      change("light.c", "off", "on", { room: "attic" }),
      {
        ...change("light.d", "off", "on", {
          at: "2024-05-06T07:08:09.010Z",
        }),
      },
    ]);
    expect(msg).toBe(
      "4 changes: light.a, light.b, light.c, light.d\n\n" +
        "Cause: user\nRoom: attic, kitchen\nAt: 2024-05-06T07:08:09.010Z",
    );
  });

  it("formats At from the last change as ISO with milliseconds", () => {
    const msg = formatMessage([
      change("light.a", "off", "on", { at: "2024-01-01T00:00:00Z" }),
      change("light.b", "off", "on", { at: "2024-01-01T00:00:01+00:00" }),
    ]);
    expect(msg.endsWith("At: 2024-01-01T00:00:01.000Z")).toBe(true);
  });

  it("throws on an empty batch", () => {
    expect(() => formatMessage([])).toThrow(RangeError);
  });
});

describe("formatMessage redaction", () => {
  it("redacts the HA token wherever it appears", () => {
    const msg = formatMessage(
      [change("sensor.SECRET123", "a", "b", { room: "SECRET123" })],
      "SECRET123",
    );
    expect(msg).not.toContain("SECRET123");
    expect(msg).toContain("***");
  });

  it("leaves the message unchanged for an empty token", () => {
    expect(formatMessage([change("light.a", "off", "on")], "")).toBe(
      formatMessage([change("light.a", "off", "on")]),
    );
  });
});

describe("formatInitialSnapshotMessage", () => {
  it("returns the fixed initial snapshot message", () => {
    expect(formatInitialSnapshotMessage()).toBe(
      "Initial snapshot\n\nCause: automation",
    );
  });
});
