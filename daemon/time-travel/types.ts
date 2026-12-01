import type { EntityState } from "../adapters/types.js";

/** How a single planned action will be handled when the plan is applied. */
export type PlanStatus = "will_apply" | "needs_approval" | "unsupported";

/** One entity change in a rewind plan. `from` is the state at HEAD, `to` is the state at the target commit. */
export interface PlanAction {
  entityId: string;
  from: EntityState | null;
  to: EntityState | null;
  status: PlanStatus;
  /** Friendly explanation, present when status is not "will_apply". */
  reason?: string;
}

/** A previewed rewind. Only planRewind and planScene produce values carrying the brand. */
export interface RewindPlan {
  readonly targetSha: string;
  readonly headSha: string;
  readonly actions: PlanAction[];
  readonly __brand: "RewindPlan";
}

/** Outcome of one PlanAction during applyRewind. */
export interface ActionResult {
  entityId: string;
  outcome: "applied" | "failed" | "skipped";
  error?: string;
}

/** Result of applyRewind: one ActionResult per PlanAction, in plan order. */
export interface RewindResult {
  actions: ActionResult[];
  /** Name of the rewind tag, or null when no new commit was produced. */
  tag: string | null;
  /** HEAD sha after the rewind. */
  sha: string;
}

/** A named restore point stored as the tag `scene/<name>`. */
export interface Scene {
  name: string;
  sha: string;
  /** Commit date of the tagged commit, ISO 8601 UTC. */
  date: string;
}

export interface TimeTravelOptions {
  /** Added to the default protected domains. */
  protectedDomains?: string[];
  /** Individual entity ids that are always protected. Default empty. */
  protectedEntityList?: string[];
}
