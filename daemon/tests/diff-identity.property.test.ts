import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";

const ENTITIES = ["light.attic", "lock.front_door"];

const changeArb = fc.record({
  id: fc.constantFrom(...ENTITIES),
  state: fc.constantFrom("on", "off", "locked", "unlocked", "x"),
  brightness: fc.integer({ min: 0, max: 255 }),
});

describe("diff identity property", () => {
  let dir: string;
  let engine: ReturnType<typeof createCommitEngine>;
  let shas: string[] = [];

  // One repo for the whole test: git is slow on Windows, and diffStates(a, a)
  // only reads history, so a fresh repo per case adds cost without adding coverage.
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "commit-engine-"));
    const changes = fc.sample(fc.array(changeArb, { minLength: 1, maxLength: 10 }), 1)[0]!;
    const sim = new SimulatorAdapter();
    engine = createCommitEngine(sim, { dataDir: dir, batchWindowMs: 1 });
    await engine.start();
    try {
      for (const c of changes) {
        await sim.trigger(c.id, { state: c.state, attributes: { brightness: c.brightness } });
      }
    } finally {
      await engine.stop();
    }
    shas = (await engine.getLog(100)).map((e) => e.sha);
  }, 120_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it(
    "Feature: commit-engine, Property 7: diff identity",
    async () => {
      // **Validates: Requirements 5.7**
      expect(shas.length).toBeGreaterThan(0);
      // Real git reads: keep runs low (15-20 range); the sha pool is small anyway.
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...shas), async (sha) => {
          expect(await engine.diffStates(sha, sha)).toEqual([]);
        }),
        { numRuns: 20 },
      );
    },
    120_000,
  );
});
