import type { EntityState } from "../adapters/types.js";

export const DEFAULT_VOLATILE_ATTRIBUTES: readonly string[] = [
  "last_changed",
  "last_updated",
  "context",
];

const REDACTED = "[redacted]";

/** Returns a copy of attrs without the top-level keys listed in `volatile`. */
export function stripVolatile(
  attrs: Record<string, unknown>,
  volatile: string[],
): Record<string, unknown> {
  const drop = new Set(volatile);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(attrs)) {
    if (!drop.has(key)) {
      out[key] = attrs[key];
    }
  }
  return out;
}

/** Compare strings by Unicode code point (not UTF-16 code unit). */
function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ra = ia.next();
    const rb = ib.next();
    if (ra.done && rb.done) return 0;
    if (ra.done) return -1;
    if (rb.done) return 1;
    const ca = ra.value.codePointAt(0) as number;
    const cb = rb.value.codePointAt(0) as number;
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
}

function canonical(value: unknown, indent: string): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  const inner = indent + "  ";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((v) => inner + canonical(v, inner));
    return "[\n" + items.join(",\n") + "\n" + indent + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(compareCodePoints);
  if (keys.length === 0) return "{}";
  const members = keys.map(
    (k) => inner + JSON.stringify(k) + ": " + canonical(obj[k], inner),
  );
  return "{\n" + members.join(",\n") + "\n" + indent + "}";
}

/**
 * Canonical JSON text for an entity: top-level keys `entityId`, `state`,
 * `attributes`; volatile attributes removed; attribute values equal to a
 * non-empty HA token replaced with `[redacted]`.
 */
export function serializeEntity(
  e: EntityState,
  volatile: string[],
  haToken: string | undefined = process.env.HA_TOKEN,
): string {
  const attributes = stripVolatile(e.attributes ?? {}, volatile);
  if (haToken !== undefined && haToken !== "") {
    for (const key of Object.keys(attributes)) {
      if (attributes[key] === haToken) {
        attributes[key] = REDACTED;
      }
    }
  }
  // Normalise through JSON so undefined/toJSON/NaN behave as in JSON.stringify.
  const plain = JSON.parse(
    JSON.stringify({ entityId: e.entityId, state: e.state, attributes }),
  ) as unknown;
  return canonical(plain, "") + "\n";
}

/** Parses Entity_File text back into an EntityState. */
export function parseEntityFile(text: string): EntityState {
  const parsed = JSON.parse(text) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("entity file is not a JSON object");
  }
  const o = parsed as Record<string, unknown>;
  if (typeof o.entityId !== "string" || typeof o.state !== "string") {
    throw new Error("entity file has invalid entityId or state");
  }
  const attrs = o.attributes;
  if (attrs === null || typeof attrs !== "object" || Array.isArray(attrs)) {
    throw new Error("entity file has invalid attributes");
  }
  return {
    entityId: o.entityId,
    state: o.state,
    attributes: attrs as Record<string, unknown>,
  };
}
