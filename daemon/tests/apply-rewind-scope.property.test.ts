import fc from "fast-check";
import type { SimpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import type { DeviceAdapter, EntityState } from "../adapters/types.js";
import type { CommitEngine } from "../commit-engine/types.js";
import { createTimeTravel } from "../time-travel/index.js";
import type { PlanAction, PlanStatus, RewindPlan } from "../time-travel/index.js";

const HEAD = "a".repeat(40);

const PROTECTED_DOMAINS = ["lock", "alarm_control_panel", "cover"];
const OPEN_DOMAINS = ["light", "switch", "climate"];

const stateArb = (entityId: string): fc.Arbitrary<EntityState> =>
  fc.constantFrom("on", "off", "locked", "unlocked").map((state) => ({
    entityId,
    state,
    attributes: {},
  }));

/** A protected entity whose recorded status may be tampered to any value, including will_apply. */
const protectedActionArb = (entityId: string): fc.Arbitrary<PlanAction> =>
  fc
    .tuple(
      stateArb(entityId),
      stateArb(entityId),
      fc.constantFrom<PlanStatus>("will_apply", "needs_approval"),
    )
    .map(([from, to, status]) => ({ entityId, from, to, status }));

const scenarioArb = fc
  .uniqueArray(
    fc.tuple(fc.constantFrom(...PROTECTED_DOMAINS, ...OPEN_DOMAINS), fc.stringMatching(/^[a-z]{1,6}$/)),
    { minLength: 1, maxLength: 10, selector: ([d, n]) => `${d}.${n}` },
  )
  .map((pairs) => pairs.map(([d, n]) => `${d}.${n}`))
  .chain((ids) => {
    const protectedIds = ids.filter((id) => PROTECTED_DOMAINS.includes(id.split(".")[0]!));
    return fc.record({
      ids: fc.constant(ids),
      actions: fc.tuple(
        ...ids.map((id) =>
          protectedIds.includes(id)
            ? protectedActionArb(id)
            : stateArb(id).chain((s) =>
                stateArb(id).map((t): PlanAction => ({ entityId: id, from: s, to: t, status: "will_apply" })),
              ),
        ),
      ),
      approvals: fc.subarray(protectedIds),
    });
  });

describe("applyRewind write-scope property", () => {
  it("Feature: time-travel, Property 3: protected or unapproved actions never reach adapter.applyState", async () => {
    // **Validates: Requirements 2.9, 3.4**
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ actions, approvals }) => {
        const calls: string[] = [];
        const adapter = {
          applyState: async (entityId: string) => {
            calls.push(entityId);
          },
        } as unknown as DeviceAdapter;
        const engine = {
          getLog: async () => [{ sha: HEAD }],
          flush: async () => {},
        } as unknown as CommitEngine;
        const git = { raw: async () => "" } as unknown as SimpleGit;
        const tt = createTimeTravel(adapter, engine, git);
        const plan = {
          targetSha: "b".repeat(40),
          headSha: HEAD,
          actions,
          __brand: "RewindPlan",
        } as RewindPlan;

        await tt.applyRewind(plan, approvals);

        const approved = new Set(approvals);
        for (const a of actions) {
          const isProtected = PROTECTED_DOMAINS.includes(a.entityId.split(".")[0]!);
          if (isProtected && !approved.has(a.entityId)) {
            expect(calls).not.toContain(a.entityId);
          }
          if (isProtected && approved.has(a.entityId)) {
            expect(calls).toContain(a.entityId);
          }
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
