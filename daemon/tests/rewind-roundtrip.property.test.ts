import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const LIGHTS = ["light.attic", "light.seance_room"];
const CLIMATE = "climate.thermostat";
const POOL = [...LIGHTS, CLIMATE];

interface Setting {
  state: string;
  level: number;
}

/** One setting per pool entity: lights carry brightness, climate carries temperature. */
const snapshotArb = fc.tuple(
  ...POOL.map((id) =>
    id === CLIMATE
      ? fc.record({
          state: fc.constantFrom("heat", "cool", "off"),
          level: fc.integer({ min: 10, max: 30 }),
        })
      : fc.record({
          state: fc.constantFrom("on", "off"),
          level: fc.integer({ min: 0, max: 255 }),
        }),
  ),
) as fc.Arbitrary<Setting[]>;

describe("rewind round-trip property", () => {
  it(
    "Feature: time-travel, Property 7: Rewind round-trip and idempotence",
    async () => {
      // **Validates: Requirements 3.17, 3.18**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);

          const apply = async (settings: Setting[]) => {
            for (let i = 0; i < POOL.length; i++) {
              const id = POOL[i]!;
              const s = settings[i]!;
              const attributes = id === CLIMATE ? { temperature: s.level } : { brightness: s.level };
              await sim.trigger(id, { state: s.state, attributes }, "user");
            }
            await engine.flush();
          };
          const poolStates = async () =>
            (await sim.getAllStates())
              .filter((e) => POOL.includes(e.entityId))
              .sort((a, b) => (a.entityId < b.entityId ? -1 : 1));

          await fc.assert(
            fc.asyncProperty(snapshotArb, snapshotArb, async (a, b) => {
              await apply(a);
              const targetSha = (await engine.getLog(1))[0]!.sha;
              const expected = await poolStates();

              await apply(b);

              const plan = await tt.planRewind(targetSha);
              await tt.applyRewind(plan, []);
              expect(await poolStates()).toEqual(expected);

              const replan = await tt.planRewind(targetSha);
              expect(replan.actions.filter((x) => x.status === "will_apply")).toEqual([]);
            }),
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
