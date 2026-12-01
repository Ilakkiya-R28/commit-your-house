import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const suffixArb = fc.stringMatching(/^[a-z0-9-]{1,20}$/);

const sceneSpecArb = fc.array(fc.record({ suffix: suffixArb, pick: fc.nat() }), {
  minLength: 1,
  maxLength: 3,
});

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

describe("scene save/list round-trip property", () => {
  it(
    "Feature: time-travel, Property 8: Scene save/list round-trip",
    async () => {
      // **Validates: Requirements 4.1, 4.4, 4.5, 4.10**
      // One repo is shared across runs; a per-run prefix keeps scene names unique.
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          let run = 0;
          await fc.assert(
            fc.asyncProperty(sceneSpecArb, async (specs) => {
              run += 1;
              // Add a new commit per run; the first run adds two so a differing sha always exists.
              for (const n of run === 1 ? [1, 2] : [1]) {
                await sim.trigger("light.attic", { state: "on", attributes: { brightness: run * 10 + n } }, "user");
                await engine.flush();
              }
              const log = await engine.getLog(200);
              expect(log.length).toBeGreaterThanOrEqual(2);

              const saved = new Map<string, string>();
              for (const spec of specs) {
                const name = `r${run}-${spec.suffix}`.slice(0, 64);
                if (saved.has(name)) continue;
                const sha = log[spec.pick % log.length]!.sha;
                await tt.saveScene(name, sha);
                saved.set(name, sha);
              }
              const scenes = await tt.listScenes();
              for (const [name, sha] of saved) {
                const matches = scenes.filter((s) => s.name === name);
                expect(matches).toHaveLength(1);
                expect(matches[0]!.sha).toBe(sha);
                expect(matches[0]!.date).toMatch(ISO_UTC);
              }
              const names = scenes.map((s) => s.name);
              expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

              // One duplicate attempt per run keeps the git-heavy test within its time budget.
              const [dupName, dupSha] = [...saved][0]!;
              const other = log.find((c) => c.sha !== dupSha)!.sha;
              await expect(tt.saveScene(dupName, other)).rejects.toThrow(dupName);
              expect(await tt.listScenes()).toEqual(scenes);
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



