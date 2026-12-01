import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { withTempDir } from "./helpers/tmp.js";

const ENTITIES = ["light.attic", "light.seance_room"];

type Ev = { id: string; real: boolean };

const evArb: fc.Arbitrary<Ev> = fc.record({
  id: fc.constantFrom(...ENTITIES),
  real: fc.boolean(),
});

async function headAndCount(repo: string): Promise<{ sha: string; count: number }> {
  const git = simpleGit({ baseDir: repo });
  const sha = (await git.raw(["rev-parse", "HEAD"])).trim();
  const count = Number.parseInt((await git.raw(["rev-list", "--count", "HEAD"])).trim(), 10);
  return { sha, count };
}

describe("flush property", () => {
  it(
    "Feature: time-travel, Property 12: flush() commits pending changes without stopping the engine",
    async () => {
      // **Validates: Requirements 6.4, 6.5**
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        // A long batch window means only flush() can close the batch, so a commit
        // existing on HEAD after flush() resolves proves flush() waited for it.
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 60_000 });
        await engine.start();
        const repo = join(tmp, "house-repo");
        // Unique brightness per real change guarantees each one differs from the committed state.
        let counter = 1000;
        try {
          await fc.assert(
            fc.asyncProperty(fc.array(evArb, { minLength: 0, maxLength: 6 }), async (events) => {
              const before = await headAndCount(repo);
              let lastReal: { id: string; brightness: number } | null = null;
              for (const ev of events) {
                if (ev.real) {
                  const brightness = counter++;
                  await sim.trigger(ev.id, { attributes: { brightness } });
                  lastReal = { id: ev.id, brightness };
                } else {
                  await sim.trigger(ev.id, {}); // identical state: not a real change
                }
              }

              await engine.flush();
              const after = await headAndCount(repo);
              if (lastReal) {
                expect(after.count).toBeGreaterThan(before.count);
                expect(after.sha).not.toBe(before.sha);
                const states = await engine.readStateAt(after.sha);
                const e = states.find((s) => s.entityId === lastReal!.id);
                expect(e?.attributes.brightness).toBe(lastReal.brightness);
              } else {
                expect(after).toEqual(before);
              }

              // Engine is still running: a further change is accepted and committed by another flush.
              const brightness = counter++;
              await sim.trigger("light.crypt_kitchen", { attributes: { brightness } });
              await engine.flush();
              const final = await headAndCount(repo);
              expect(final.count).toBe(after.count + 1);
              const states = await engine.readStateAt(final.sha);
              expect(states.find((s) => s.entityId === "light.crypt_kitchen")?.attributes.brightness).toBe(
                brightness,
              );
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
