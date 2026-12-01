import { join } from "node:path";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

async function withTimeTravel(
  fn: (
    tt: ReturnType<typeof createTimeTravel>,
    sim: SimulatorAdapter,
    engine: ReturnType<typeof createCommitEngine>,
  ) => Promise<void>,
): Promise<void> {
  await withTempDir(async (tmp) => {
    const sim = new SimulatorAdapter();
    const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
    await engine.start();
    try {
      const git = simpleGit({ baseDir: join(tmp, "house-repo") });
      await fn(createTimeTravel(sim, engine, git), sim, engine);
    } finally {
      await engine.stop();
    }
  });
}

describe("time-travel planning and scenes", () => {
  // Validates: Requirements 1.9
  it("planRewind rejects an unknown sha with an error naming it", async () => {
    await withTimeTravel(async (tt) => {
      const unknown = "0123456789abcdef0123456789abcdef01234567";
      await expect(tt.planRewind(unknown)).rejects.toThrow(unknown);
      await expect(tt.planRewind("not-a-sha")).rejects.toThrow("not-a-sha");
    });
  }, 120_000);

  // Validates: Requirements 1.10
  it("planRewind to the current HEAD yields an empty plan", async () => {
    await withTimeTravel(async (tt, sim, engine) => {
      await sim.trigger("light.attic", { state: "on" }, "user");
      await engine.flush();
      const head = (await engine.getLog(1))[0];
      expect(head).toBeDefined();
      const plan = await tt.planRewind(head!.sha);
      expect(plan.targetSha).toBe(head!.sha);
      expect(plan.headSha).toBe(head!.sha);
      expect(plan.actions).toEqual([]);
    });
  }, 120_000);

  // Validates: Requirements 4.6
  it("listScenes is empty on a fresh repo", async () => {
    await withTimeTravel(async (tt) => {
      expect(await tt.listScenes()).toEqual([]);
    });
  }, 120_000);

  // Validates: Requirements 4.8
  it("planScene rejects an unknown scene name with an error naming it", async () => {
    await withTimeTravel(async (tt) => {
      await expect(tt.planScene("no-such-scene")).rejects.toThrow("no-such-scene");
    });
  }, 120_000);
});
