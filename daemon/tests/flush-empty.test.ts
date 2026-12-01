import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { withTempDir } from "./helpers/tmp.js";

describe("flush() with nothing pending", () => {
  // Validates: Requirements 6.5
  it("creates no commit", async () => {
    await withTempDir(async (tmp) => {
      const engine = createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: 1 });
      await engine.start();
      try {
        const before = await engine.getLog(100);
        await engine.flush();
        await engine.flush();
        const after = await engine.getLog(100);
        expect(after).toHaveLength(before.length);
        expect(after.map((e) => e.sha)).toEqual(before.map((e) => e.sha));
      } finally {
        await engine.stop();
      }
    });
  }, 120_000);
});
