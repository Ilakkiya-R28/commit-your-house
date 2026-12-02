import { join } from "node:path";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import type { RewindPlan } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

type Engine = ReturnType<typeof createCommitEngine>;
type TT = ReturnType<typeof createTimeTravel>;

async function withHouse(
  fn: (ctx: {
    tt: TT;
    sim: SimulatorAdapter;
    engine: Engine;
    git: ReturnType<typeof simpleGit>;
    applyCalls: string[];
  }) => Promise<void>,
): Promise<void> {
  await withTempDir(async (tmp) => {
    const sim = new SimulatorAdapter();
    const applyCalls: string[] = [];
    const original = sim.applyState.bind(sim);
    sim.applyState = async (entityId, desired) => {
      applyCalls.push(entityId);
      return original(entityId, desired);
    };
    const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
    await engine.start();
    try {
      const git = simpleGit({ baseDir: join(tmp, "house-repo") });
      await fn({ tt: createTimeTravel(sim, engine, git), sim, engine, git, applyCalls });
    } finally {
      await engine.stop();
    }
  });
}

describe("applyRewind", () => {
  // Validates: Requirements 3.7
  it("rejects a hand-built plan without calling applyState", async () => {
    await withHouse(async ({ tt, engine, applyCalls }) => {
      const head = (await engine.getLog(1))[0]!;
      const forged = {
        targetSha: head.sha,
        headSha: head.sha,
        actions: [
          {
            entityId: "light.attic",
            from: { entityId: "light.attic", state: "off", attributes: {} },
            to: { entityId: "light.attic", state: "on", attributes: {} },
            status: "will_apply",
          },
        ],
      } as unknown as RewindPlan;
      await expect(tt.applyRewind(forged, [])).rejects.toThrow(/previewed/);
      expect(applyCalls).toEqual([]);
    });
  }, 120_000);

  // Validates: Requirements 3.15
  it("returns tag null and creates no commit for a zero-change plan", async () => {
    await withHouse(async ({ tt, sim, engine, applyCalls }) => {
      await sim.trigger("light.attic", { state: "on" }, "user");
      await engine.flush();
      const before = await engine.getLog(50);
      const plan = await tt.planRewind(before[0]!.sha);
      expect(plan.actions).toEqual([]);

      const result = await tt.applyRewind(plan, []);
      expect(result.tag).toBeNull();
      expect(result.actions).toEqual([]);
      expect(result.sha).toBe(before[0]!.sha);
      expect(applyCalls).toEqual([]);
      expect((await engine.getLog(50)).length).toBe(before.length);
    });
  }, 120_000);

  // Validates: Requirements 3.6, 3.8, 3.9
  it("applies a plan end to end with a ghost commit and a rewind tag at HEAD", async () => {
    await withHouse(async ({ tt, sim, engine, git }) => {
      const original = (await engine.getLog(1))[0]!;
      await sim.trigger("light.attic", { state: "on", attributes: { brightness: 200 } }, "user");
      await engine.flush();
      const headBefore = (await engine.getLog(1))[0]!;
      expect(headBefore.sha).not.toBe(original.sha);

      const plan = await tt.planRewind(original.sha);
      expect(plan.actions.map((a) => a.entityId)).toEqual(["light.attic"]);
      expect(plan.actions[0]!.status).toBe("will_apply");

      const result = await tt.applyRewind(plan, []);
      expect(result.actions).toEqual([{ entityId: "light.attic", outcome: "applied" }]);

      const log = await engine.getLog(50);
      expect(log[1]!.sha).toBe(headBefore.sha);
      expect(log[0]!.sha).toBe(result.sha);
      expect(log[0]!.sha).not.toBe(headBefore.sha);
      expect(log[0]!.cause).toBe("ghost");

      expect(result.tag).toMatch(/^rewind-[0-9a-f]{7}-\d{8}T\d{9}Z/);
      const tagged = (await git.raw(["rev-parse", `refs/tags/${result.tag}^{commit}`])).trim();
      expect(tagged).toBe(result.sha);

      const restored = (await engine.readStateAt(result.sha)).find(
        (s) => s.entityId === "light.attic",
      );
      expect(restored?.state).toBe("off");
    });
  }, 120_000);
});
