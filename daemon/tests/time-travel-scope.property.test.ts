import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it, vi } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const ENTITIES = ["light.attic", "lock.front_door", "light.seance_room"];

const eventArb = fc.record({
  id: fc.constantFrom(...ENTITIES),
  state: fc.constantFrom("on", "off", "locked", "unlocked"),
  brightness: fc.integer({ min: 0, max: 255 }),
});

describe("time-travel read/write scope property", () => {
  it(
    "Feature: time-travel, Property 3: planRewind and applyRewind are read/write-scoped as declared (planRewind half)",
    async () => {
      // **Validates: Requirements 1.8**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          const snapshot = async () => ({
            head: (await git.raw(["rev-parse", "HEAD"])).trim(),
            tags: (await git.raw(["tag", "--list"])).trim(),
            states: JSON.stringify(
              (await sim.getAllStates()).sort((a, b) => (a.entityId < b.entityId ? -1 : 1)),
            ),
          });
          await fc.assert(
            fc.asyncProperty(
              fc.array(eventArb, { minLength: 1, maxLength: 6 }),
              fc.nat(),
              async (events, pick) => {
                for (const e of events) {
                  await sim.trigger(e.id, { state: e.state, attributes: { brightness: e.brightness } }, "user");
                }
                await engine.flush();
                const log = await engine.getLog(50);
                const target = log[pick % log.length]!.sha;
                const before = await snapshot();
                await tt.planRewind(target);
                const after = await snapshot();
                expect(after).toEqual(before);
              },
            ),
            { numRuns: 8 },
          );
        } finally {
          await engine.stop();
        }
      });
    },
    120_000,
  );
});

describe("time-travel stale plan property", () => {
  it(
    "Feature: time-travel, Property 6: Stale plans are rejected",
    async () => {
      // **Validates: Requirements 3.16**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          const applySpy = vi.spyOn(sim, "applyState");
          // A running counter makes every triggered brightness unique, so each event changes state and moves HEAD.
          let counter = 1;
          await fc.assert(
            fc.asyncProperty(
              fc.array(fc.constantFrom(...ENTITIES), { minLength: 1, maxLength: 6 }),
              async (ids) => {
                // Make sure the repo has history to plan against.
                await sim.trigger(ids[0]!, { state: "on", attributes: { brightness: counter++ } }, "user");
                await engine.flush();
                const log = await engine.getLog(50);
                const target = log[log.length - 1]!.sha;
                const plan = await tt.planRewind(target);

                for (const id of ids) {
                  await sim.trigger(id, { state: "on", attributes: { brightness: counter++ } }, "user");
                }
                await engine.flush();
                const headNow = (await engine.getLog(1))[0]!.sha;
                expect(headNow).not.toBe(plan.headSha);

                applySpy.mockClear();
                await expect(tt.applyRewind(plan, [])).rejects.toThrow(/stale/i);
                expect(applySpy).not.toHaveBeenCalled();
              },
            ),
            { numRuns: 8 },
          );
        } finally {
          await engine.stop();
        }
      });
    },
    120_000,
  );
});
