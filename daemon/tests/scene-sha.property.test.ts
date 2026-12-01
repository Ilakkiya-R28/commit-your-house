import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const HEX40 = /^[0-9a-fA-F]{40}$/;

/** Strings that are not 40 hex chars: arbitrary text, or prefixes/extensions of a real sha. */
const malformedArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 60 }),
  fc.stringMatching(/^[0-9a-f]{1,39}$/),
  fc.stringMatching(/^[0-9a-f]{41,50}$/),
  fc.stringMatching(/^[g-z]{40}$/),
);

/** Well-formed 40-hex strings that name no commit in the repo. */
const missingArb = fc.stringMatching(/^[0-9a-f]{40}$/);

const sequenceArb = fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 6 });

describe("scene sha validation property", () => {
  it(
    "Feature: time-travel, Property 9: Scene naming and sha validation reject invalid input (sha)",
    async () => {
      // **Validates: Requirements 1.9, 4.3**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          let run = 0;
          await fc.assert(
            fc.asyncProperty(
              sequenceArb,
              fc.array(fc.oneof(malformedArb, missingArb), { minLength: 1, maxLength: 3 }),
              async (values, badShas) => {
                run += 1;
                for (const v of values) {
                  await sim.trigger("light.attic", { state: "on", attributes: { brightness: run * 100 + v } }, "user");
                  await engine.flush();
                }
                const real = new Set((await engine.getLog(200)).map((c) => c.sha));
                const scenesBefore = await tt.listScenes();
                const tagsBefore = await git.raw(["tag", "--list"]);

                for (const bad of badShas) {
                  // Uppercase variants of real shas would be accepted; skip those.
                  if (real.has(bad) || (HEX40.test(bad) && real.has(bad.toLowerCase()))) continue;
                  const name = `bad-${run}`;
                  await expect(tt.saveScene(name, bad)).rejects.toThrow(bad);
                  await expect(tt.planRewind(bad)).rejects.toThrow(bad);
                }

                expect(await tt.listScenes()).toEqual(scenesBefore);
                expect(await git.raw(["tag", "--list"])).toBe(tagsBefore);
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
