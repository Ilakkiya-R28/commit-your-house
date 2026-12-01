import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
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

describe("planScene equivalence property", () => {
  it(
    "Feature: time-travel, Property 11: planScene is equivalent to planRewind on the scene's sha",
    async () => {
      // **Validates: Requirements 4.7, 4.9**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          let counter = 0;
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
                const sha = log[pick % log.length]!.sha;
                const name = `scene-${counter++}`;
                await tt.saveScene(name, sha);
                const viaScene = await tt.planScene(name);
                const viaSha = await tt.planRewind(sha);
                expect(viaScene.targetSha).toBe(viaSha.targetSha);
                expect(viaScene.targetSha).toBe(sha);
                expect(viaScene.actions).toEqual(viaSha.actions);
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
