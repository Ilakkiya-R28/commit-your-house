import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const ENTITIES = ["light.attic", "lock.front_door", "light.seance_room"];

type Op =
  | { kind: "trigger"; id: string; state: string }
  | { kind: "plan"; pick: number }
  | { kind: "apply"; pick: number }
  | { kind: "saveScene"; pick: number }
  | { kind: "listScenes" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant("trigger" as const),
    id: fc.constantFrom(...ENTITIES),
    state: fc.constantFrom("on", "off", "locked", "unlocked"),
  }),
  fc.record({ kind: fc.constant("plan" as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant("apply" as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant("saveScene" as const), pick: fc.nat() }),
  fc.constant<Op>({ kind: "listScenes" }),
);

describe("time-travel history property", () => {
  it(
    "Feature: time-travel, Property 5: History only grows and stays an ancestor chain",
    async () => {
      // **Validates: Requirements 3.6, 3.13, 3.14**
      // One repo is shared across runs, so every run extends the accumulated history.
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        try {
          const git = simpleGit({ baseDir: join(tmp, "house-repo") });
          const tt = createTimeTravel(sim, engine, git);
          const observed = new Set<string>();
          // A running counter makes each trigger a real change, so it always produces a commit.
          let counter = 1;
          let sceneCounter = 0;

          const seed = async () => {
            await sim.trigger("light.attic", { state: "on", attributes: { brightness: counter++ } }, "user");
            await engine.flush();
          };
          const count = async () =>
            Number.parseInt((await git.raw(["rev-list", "--count", "HEAD"])).trim(), 10);
          const ancestors = async () =>
            new Set((await git.raw(["rev-list", "HEAD"])).split("\n").filter((s) => s.length > 0));
          const observe = async () => {
            for (const c of await engine.getLog(500)) observed.add(c.sha);
          };

          await fc.assert(
            fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 6 }), async (ops) => {
              await seed();
              await observe();
              let before = await count();
              for (const op of ops) {
                const log = await engine.getLog(500);
                const pickSha = (n: number) => log[n % log.length]!.sha;
                switch (op.kind) {
                  case "trigger":
                    await sim.trigger(
                      op.id,
                      { state: op.state, attributes: { brightness: counter++ } },
                      "user",
                    );
                    await engine.flush();
                    break;
                  case "plan":
                    await tt.planRewind(pickSha(op.pick));
                    break;
                  case "apply": {
                    const plan = await tt.planRewind(pickSha(op.pick));
                    const approvals = plan.actions
                      .filter((a) => a.status === "needs_approval")
                      .map((a) => a.entityId);
                    await tt.applyRewind(plan, approvals);
                    break;
                  }
                  case "saveScene":
                    await tt.saveScene(`scene-${sceneCounter++}`, pickSha(op.pick));
                    break;
                  case "listScenes":
                    await tt.listScenes();
                    break;
                }
                await observe();
                const after = await count();
                expect(after).toBeGreaterThanOrEqual(before);
                before = after;
                const chain = await ancestors();
                for (const sha of observed) expect(chain.has(sha)).toBe(true);
              }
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
