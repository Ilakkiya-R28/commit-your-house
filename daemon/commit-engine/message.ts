import type { StateChange } from "../adapters/types.js";
import { redact } from "../adapters/shared/redact.js";

const MAX_LISTED_IDS = 5;

type Cause = StateChange["cause"] | "mixed";

function resolveCause(changes: StateChange[]): Cause {
  const distinct = new Set(changes.map((c) => c.cause));
  if (distinct.size === 1) {
    return [...distinct][0] as Cause;
  }
  return "mixed";
}

function formatAt(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toISOString();
}

function buildSubject(changes: StateChange[]): string {
  // Distinct entity ids in first-appearance order; last change per entity.
  const lastByEntity = new Map<string, StateChange>();
  for (const c of changes) {
    lastByEntity.set(c.entityId, c);
  }
  const ids = [...lastByEntity.keys()];

  if (ids.length === 1) {
    const c = lastByEntity.get(ids[0]!)!;
    const oldState = c.oldState === null ? "none" : c.oldState.state;
    return `${ids[0]}: ${oldState} -> ${c.newState.state}`;
  }

  const listed = ids.slice(0, MAX_LISTED_IDS).join(", ");
  const extra = ids.length - MAX_LISTED_IDS;
  const tail = extra > 0 ? `, +${extra} more` : "";
  return `${ids.length} changes: ${listed}${tail}`;
}

function collectRooms(changes: StateChange[]): string[] {
  let rooms: string[] = [];
  for (const c of changes) {
    const room = c.newState.attributes["room"];
    if (typeof room === "string" && room !== "" && !rooms.includes(room)) {
      rooms = [...rooms, room];
    }
  }
  return rooms;
}

/**
 * Compose a commit message (subject, one blank line, trailers) for a batch.
 * `changes` must be non-empty. When `haToken` is non-empty, any occurrence
 * of it in the final message is redacted.
 */
export function formatMessage(changes: StateChange[], haToken?: string): string {
  if (changes.length === 0) {
    throw new RangeError("formatMessage requires at least one change");
  }
  let trailers = [`Cause: ${resolveCause(changes)}`];
  const rooms = collectRooms(changes);
  if (rooms.length > 0) {
    trailers = [...trailers, `Room: ${rooms.join(", ")}`];
  }
  trailers = [...trailers, `At: ${formatAt(changes[changes.length - 1]!.at)}`];

  const message = `${buildSubject(changes)}\n\n${trailers.join("\n")}`;
  return haToken ? redact(message, haToken) : message;
}

export function formatInitialSnapshotMessage(): string {
  return "Initial snapshot\n\nCause: automation";
}
