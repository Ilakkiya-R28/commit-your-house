import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { withTempDir } from "./helpers/tmp.js";

// git-backed properties use fewer runs because real git commits are slow on Windows; in-memory properties keep 100 runs.
const ENTITIES = ["light.attic", "lock.front_door"];

type Op =
  | { kind: "change"; id: string; state: string; brightness: number }
  | { kind: "flush" }
  | { kind: "getLog"; limit: number }
  | { kind: "readStateAt" }
  | { kind: "diffStates" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant("change" as const),
    id: fc.constantFrom(...ENTITIES),
    state: fc.constantFrom("on", "off", "locked", "unlocked", "x"),
    brightness: fc.integer({ min: 0, max: 255 }),
  }),
  fc.constant<Op>({ kind: "flush" }),
  fc.record({ kind: fc.constant("getLog" as const), limit: fc.integer({ min: 1, max: 20 }) }),
  fc.constant<Op>({ kind: "readStateAt" }),
  fc.constant<Op>({ kind: "diffStates" }),
);

async function commitCount(repo: string): Promise<number> {
  const out = await simpleGit({ baseDir: repo }).raw(["rev-list", "--count", "HEAD"]);
  return Number.parseInt(out.trim(), 10);
}

describe("history never shrinks property", () => {
  it(
    "Feature: commit-engine, Property 6: history never shrinks",
    async () => {
      // **Validates: Requirements 7.6, 6.1**
      // One repo is shared across runs: git is slow, and the property (count never
      // decreases) holds for the whole accumulated history, so every run extends it.
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        let engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        const repo = join(tmp, "house-repo");
        try {
          await fc.assert(
            fc.asyncProperty(fc.array(opArb, { minLength: 0, maxLength: 50 }), async (ops) => {
              let before = await commitCount(repo);
              for (const op of ops) {
                switch (op.kind) {
                  case "change":
                    await sim.trigger(op.id, { state: op.state, attributes: { brightness: op.brightness } });
                    break;
                  case "flush":
                    await engine.stop();
                    engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
                    await engine.start();
                    break;
                  case "getLog":
                    await engine.getLog(op.limit);
                    break;
                  case "readStateAt":
                  case "diffStates": {
                    const log = await engine.getLog(2);
                    const head = log[0]!.sha;
                    if (op.kind === "readStateAt") await engine.readStateAt(head);
                    else await engine.diffStates(log[log.length - 1]!.sha, head);
                    break;
                  }
                }
                const after = await commitCount(repo);
                expect(after).toBeGreaterThanOrEqual(before);
                before = after;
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
