import fc from "fast-check";
import type { SimpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import type { DeviceAdapter, EntityState } from "../adapters/types.js";
import type { CommitEngine } from "../commit-engine/types.js";
import { createSafetyPolicy } from "../safety/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { classifyAction } from "../time-travel/plan.js";
import type { PlanAction, PlanStatus, RewindPlan } from "../time-travel/index.js";

const HEAD = "a".repeat(40);

const DOMAINS = ["light", "switch", "lock", "alarm_control_panel", "cover", "climate"];

const stateArb = (entityId: string): fc.Arbitrary<EntityState | null> =>
  fc.option(
    fc.constantFrom("on", "off", "locked", "unlocked").map((state) => ({
      entityId,
      state,
      attributes: {},
    })),
    { nil: null },
  );

const statusArb: fc.Arbitrary<PlanStatus> = fc.constantFrom(
  "will_apply",
  "needs_approval",
  "unsupported",
);

const actionArb = (entityId: string): fc.Arbitrary<PlanAction> =>
  fc
    .tuple(stateArb(entityId), stateArb(entityId), statusArb)
    .map(([from, to, status]) => ({ entityId, from, to, status }));

/** Unique entity ids with mixed domains, each paired with a flag pair (approved, rejected). */
const scenarioArb = fc
  .uniqueArray(
    fc.tuple(fc.constantFrom(...DOMAINS), fc.stringMatching(/^[a-z]{1,6}$/)),
    { maxLength: 12, selector: ([d, n]) => `${d}.${n}` },
  )
  .map((pairs) => pairs.map(([d, n]) => `${d}.${n}`))
  .chain((ids) =>
    fc.record({
      actions: fc.tuple(...ids.map(actionArb)),
      approvals: fc.subarray(ids),
      rejects: fc.subarray(ids),
      extraApprovals: fc.array(fc.constantFrom("light.unknown", "lock.unknown")),
    }),
  );

function stubEngine(): CommitEngine {
  return {
    getLog: async () => [{ sha: HEAD }],
    flush: async () => {},
  } as unknown as CommitEngine;
}

const stubGit = { raw: async () => "" } as unknown as SimpleGit;

describe("applyRewind applied calls and results property", () => {
  it("Feature: time-travel, Property 4: applied calls and results match plan status exactly", async () => {
    // **Validates: Requirements 3.1, 3.2, 3.3, 3.11, 3.12**
    const safety = createSafetyPolicy();
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ actions, approvals, rejects, extraApprovals }) => {
        const rejectSet = new Set(rejects);
        const calls: string[] = [];
        const adapter = {
          applyState: async (entityId: string) => {
            calls.push(entityId);
            if (rejectSet.has(entityId)) throw new Error(`device ${entityId} refused`);
          },
        } as unknown as DeviceAdapter;
        const tt = createTimeTravel(adapter, stubEngine(), stubGit);
        const plan = {
          targetSha: "b".repeat(40),
          headSha: HEAD,
          actions,
          __brand: "RewindPlan",
        } as RewindPlan;
        const approvalList = [...approvals, ...extraApprovals];
        const approved = new Set(approvalList);

        const result = await tt.applyRewind(plan, approvalList);

        const expectedCalls = actions
          .filter((a) => {
            const fresh = classifyAction(a.entityId, a.from, a.to, safety);
            return (
              fresh.status === "will_apply" ||
              (fresh.status === "needs_approval" && approved.has(a.entityId))
            );
          })
          .map((a) => a.entityId);
        expect([...calls].sort()).toEqual([...expectedCalls].sort());

        expect(result.actions.map((r) => r.entityId)).toEqual(actions.map((a) => a.entityId));
        const called = new Set(calls);
        for (const r of result.actions) {
          if (!called.has(r.entityId)) {
            expect(r.outcome).toBe("skipped");
          } else if (rejectSet.has(r.entityId)) {
            expect(r.outcome).toBe("failed");
            expect(typeof r.error).toBe("string");
            expect(r.error!.length).toBeGreaterThan(0);
          } else {
            expect(r.outcome).toBe("applied");
          }
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
