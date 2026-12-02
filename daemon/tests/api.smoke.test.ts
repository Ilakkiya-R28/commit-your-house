import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime.js";
import { createServer } from "../src/index.js";
import { withTempDir } from "./helpers/tmp.js";

describe("api smoke", () => {
  it("serves state, log, and the plan then apply flow", async () => {
    await withTempDir(async (dir) => {
      const rt = await createRuntime({ adapter: "simulator", dataDir: dir, batchWindowMs: 1 });
      await rt.start();
      const app = await createServer(rt);
      try {
        const state = await app.inject({ method: "GET", url: "/api/state" });
        expect(state.statusCode).toBe(200);
        expect(state.json().entities.length).toBeGreaterThan(0);

        const trig = await app.inject({
          method: "POST",
          url: "/api/sim/trigger",
          payload: { entityId: "light.attic", state: "on", attributes: { brightness: 100 } },
        });
        expect(trig.statusCode).toBe(200);
        await rt.engine.flush();

        const log = await app.inject({ method: "GET", url: "/api/log?limit=10" });
        const commits = log.json().commits as Array<{ sha: string; message: string }>;
        expect(commits.length).toBe(2);
        const initialSha = commits[commits.length - 1]!.sha;

        const bad = await app.inject({ method: "GET", url: "/api/log?limit=abc" });
        expect(bad.statusCode).toBe(400);

        const plan = await app.inject({
          method: "POST",
          url: "/api/rewind/plan",
          payload: { sha: initialSha },
        });
        expect(plan.statusCode).toBe(200);
        const { planId } = plan.json() as { planId: string };
        expect(typeof planId).toBe("string");

        const unknown = await app.inject({
          method: "POST",
          url: "/api/rewind/apply",
          payload: { planId: "nope", approvals: [] },
        });
        expect(unknown.statusCode).toBe(404);

        // A client-supplied plan must be ignored; the stored plan is applied.
        const applied = await app.inject({
          method: "POST",
          url: "/api/rewind/apply",
          payload: { planId, approvals: [], plan: { actions: [], headSha: "x", __brand: "RewindPlan" } },
        });
        expect(applied.statusCode).toBe(200);
        const attic = (await rt.sim!.getAllStates()).find((e) => e.entityId === "light.attic");
        expect(attic?.state).toBe("off");

        // The plan is single-use.
        const again = await app.inject({
          method: "POST",
          url: "/api/rewind/apply",
          payload: { planId, approvals: [] },
        });
        expect(again.statusCode).toBe(404);
      } finally {
        await app.close();
        await rt.stop();
      }
    });
  }, 120_000);
});
