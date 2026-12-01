import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import { parseEntityFile, serializeEntity } from "../commit-engine/serializer.js";
import type { EntityState } from "../adapters/types.js";

// Feature: commit-engine, Property 8: HA_TOKEN redaction
// **Validates: Requirements 6.3, 6.4, 6.5**

const RUNS = { numRuns: 100 };

const normalize = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

const keyArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter((k) => k !== "__proto__");

// Distinctive token so a verbatim-substring check cannot collide with random data.
const tokenArb = fc
  .stringMatching(/^[A-Za-z0-9_-]{12,32}$/)
  .map((s) => `tok.${s}.`);

/** Entity whose attributes include at least one value equal to `token`. */
const scenarioArb = fc
  .record({
    token: tokenArb,
    state: fc.string({ maxLength: 12 }),
    others: fc.dictionary(
      keyArb,
      fc.oneof(fc.constant(""), fc.jsonValue({ maxDepth: 2 })),
      { maxKeys: 6 },
    ),
    tokenKeys: fc.uniqueArray(keyArb, { minLength: 1, maxLength: 4 }),
  })
  .map(({ token, state, others, tokenKeys }) => {
    const attributes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(others)) attributes[k] = normalize(v);
    for (const k of tokenKeys) attributes[k] = token;
    const entity: EntityState = { entityId: "light.attic", state, attributes };
    return { token, entity, tokenKeys: new Set(tokenKeys) };
  });

describe("serializeEntity HA_TOKEN redaction (Property 8)", () => {
  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env.HA_TOKEN;
    delete process.env.HA_TOKEN; // undefined arg falls back to the env var
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.HA_TOKEN;
    else process.env.HA_TOKEN = savedEnv;
  });

  it("replaces every attribute value equal to the token with [redacted], leaves the rest unchanged, and never emits the token", () => {
    fc.assert(
      fc.property(scenarioArb, ({ token, entity, tokenKeys }) => {
        const text = serializeEntity(entity, [], token);
        const parsed = parseEntityFile(text);

        expect(text).not.toContain(token);
        expect(parsed.entityId).toBe(entity.entityId);
        expect(parsed.state).toBe(entity.state);
        expect(Object.keys(parsed.attributes).sort()).toEqual(
          Object.keys(entity.attributes).sort(),
        );
        for (const [k, v] of Object.entries(entity.attributes)) {
          if (tokenKeys.has(k)) {
            expect(parsed.attributes[k]).toBe("[redacted]");
          } else {
            expect(parsed.attributes[k]).toEqual(normalize(v));
          }
        }
      }),
      RUNS,
    );
  });

  it("does not redact anything (including empty strings) when the token is unset or empty", () => {
    fc.assert(
      fc.property(
        scenarioArb,
        fc.constantFrom<string | undefined>(undefined, ""),
        ({ token, entity }, unsetToken) => {
          const parsed = parseEntityFile(serializeEntity(entity, [], unsetToken));
          for (const [k, v] of Object.entries(entity.attributes)) {
            expect(parsed.attributes[k]).toEqual(normalize(v));
          }
          expect(Object.values(parsed.attributes)).not.toContain("[redacted]");
          // Token values are left verbatim when no token is configured.
          expect(
            Object.values(parsed.attributes).filter((v) => v === token).length,
          ).toBeGreaterThan(0);
        },
      ),
      RUNS,
    );
  });
});
