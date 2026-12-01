import type { EntityState } from "../adapters/types.js";
import type { SafetyPolicy } from "../safety/index.js";
import type { PlanAction } from "./types.js";

/** Classifies one diff entry into a PlanAction. Pure; no I/O. */
export function classifyAction(
  entityId: string,
  from: EntityState | null,
  to: EntityState | null,
  safety: SafetyPolicy,
): PlanAction {
  if (from === null || to === null) {
    return {
      entityId,
      from,
      to,
      status: "unsupported",
      reason: safety.reasonFor(entityId, "unsupported"),
    };
  }
  if (safety.isProtected(entityId)) {
    return {
      entityId,
      from,
      to,
      status: "needs_approval",
      reason: safety.reasonFor(entityId, "protected"),
    };
  }
  return { entityId, from, to, status: "will_apply" };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    const x = a as unknown[];
    const y = b as unknown[];
    return x.length === y.length && x.every((v, i) => deepEqual(v, y[i]));
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  return keys.every(
    (k) => Object.prototype.hasOwnProperty.call(y, k) && deepEqual(x[k], y[k]),
  );
}

/** Entity_Equality: same state string and deeply equal attributes, key order ignored. */
function sameEntity(a: EntityState | null, b: EntityState | null): boolean {
  if (a === null || b === null) return a === b;
  return a.state === b.state && deepEqual(a.attributes, b.attributes);
}

/**
 * Builds a PlanAction list from diffStates()-shaped entries.
 * `before` is the target state (plan `to`), `after` is the HEAD state (plan `from`).
 * Entries equal under Entity_Equality are omitted; the result is sorted ascending by entityId.
 */
export function buildPlan(
  entries: Array<{ entityId: string; before: EntityState | null; after: EntityState | null }>,
  safety: SafetyPolicy,
): PlanAction[] {
  return entries
    .filter((e) => !sameEntity(e.before, e.after))
    .map((e) => classifyAction(e.entityId, e.after, e.before, safety))
    .sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
}
