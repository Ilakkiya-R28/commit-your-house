import type { StateChange } from "../types.js";

export type Cause = StateChange["cause"];

export const CONTEXT_TTL_MS = 60_000;

/**
 * Set of HA context ids issued by the daemon. Entries expire after `ttlMs`.
 * The clock defaults to Date.now (looked up at call time, so fake timers work).
 */
export class ContextRegistry {
  private readonly entries = new Map<string, number>();

  constructor(
    private readonly ttlMs: number = CONTEXT_TTL_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  add(id: string): void {
    this.evict();
    this.entries.set(id, this.now());
  }

  has(id: string): boolean {
    this.evict();
    return this.entries.has(id);
  }

  private evict(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, addedAt] of this.entries) {
      if (addedAt <= cutoff) this.entries.delete(id);
    }
  }
}

export function detectCause(
  ctx: { id: string; user_id: string | null },
  registry: ContextRegistry,
): Cause {
  if (registry.has(ctx.id)) return "ghost";
  if (ctx.user_id !== null && ctx.user_id !== undefined) return "user";
  return "automation";
}
