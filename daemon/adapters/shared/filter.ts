import type { EntityState } from "../types.js";

export const DEFAULT_NOISY_DOMAINS: readonly string[] = [
  "sun",
  "weather",
  "update",
  "person",
  "device_tracker",
];

/** True when the entity's domain (text before the first '.') is in `domains`. */
export function isNoisy(
  entityId: string,
  domains: readonly string[] = DEFAULT_NOISY_DOMAINS,
): boolean {
  const dot = entityId.indexOf(".");
  const domain = dot === -1 ? entityId : entityId.slice(0, dot);
  return domains.includes(domain);
}

/** Recursive deep equality. Object key order is ignored; array order matters. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }

  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;

  if (aIsArray) {
    const arrA = a as unknown[];
    const arrB = b as unknown[];
    if (arrA.length !== arrB.length) return false;
    return arrA.every((v, i) => deepEqual(v, arrB[i]));
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  if (keysA.length !== Object.keys(objB).length) return false;
  return keysA.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(objB, k) &&
      deepEqual(objA[k], objB[k]),
  );
}

/** A change is real when there is no previous state, or state/attributes differ. */
export function isRealChange(
  oldState: EntityState | null,
  newState: EntityState,
): boolean {
  if (oldState === null) return true;
  return (
    oldState.state !== newState.state ||
    !deepEqual(oldState.attributes, newState.attributes)
  );
}
