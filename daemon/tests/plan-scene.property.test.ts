import { join } from "node:path";
import fc from "fast-check";
import { simpleGit, type SimpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import type { EntityState } from "../adapters/types.js";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import { createCommitEngine } from "../commit-engine/index.js";
import type { CommitEngine } from "../commit-engine/types.js";
import { createTimeTravel } from "../time-travel/index.js";
import { withTempDir } from "./helpers/tmp.js";

const ENTITIES = ["light.attic", "lock.front_door", "light.seance_room"];

type Snapshot = Record<string, EntityState | null>;

/** In-memory commit-engine Read API: commits are snapshots, sha is the index as 40 hex chars. */
function fakeEngine(history: Snapshot[]): CommitEngine {
  const shaOf = (i: number): string => i.toString(16).padStart(40, "0");
  const indexOf = (sha: string): number => {
    const i = /^[0-9a-f]{40}$/.test(sha) ? parseInt(sha, 16) : -1;
    if (i < 0 || i >= history.length) throw new Error(`unknown commit: ${sha}`);
    return i;
  };
  return {
    getLog: async (limit: number) =>
      history
        .map((_, i) => ({ sha: shaOf(history.length - 1 - i) }))
        .slice(0, limit),
    diffStates: async (a: string, b: string) => {
      const sa = history[indexOf(a)]!;
      const sb = history[indexOf(b)]!;
      return ENTITIES.map((entityId) => ({
        entityId,
        before: sa[entityId] ?? null,
        after: sb[entityId] ?? null,
      }));
    },
    flush: async () => {},
  } as unknown as CommitEngine;
}

/** In-memory tag store answering the few git.raw calls that planScene and saveScene make. */
function fakeTagGit(validSha: (sha: string) => boolean): SimpleGit {
  const tags = new Map<string, string>();
  return {
    raw: async (args: string[]) => {
      if (args[0] === "tag" && args[1] === "--list") {
        const pattern = args[2]!;
        const names = [...tags.keys()].filter((n) =>
          pattern.endsWith("*") ? n.startsWith(pattern.slice(0, -1)) : n === pattern,
        );
        return names.join("\n");
      }
      if (args[0] === "tag") {
        if (!validSha(args[2]!)) throw new Error("bad object");
        tags.set(args[1]!, args[2]!);
        return "";
      }
      if (args[0] === "rev-parse") {
        const m = /^refs\/tags\/(.*)\^\{commit\}$/.exec(args[args.length - 1]!);
        const sha = m ? tags.get(m[1]!) : undefined;
        if (sha === undefined) throw new Error("not found");
        return `${sha}\n`;
      }
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    },
  } as unknown as SimpleGit;
}

const stateArb = (entityId: string): fc.Arbitrary<EntityState | null> =>
  fc.option(
    fc
      .tuple(fc.constantFrom("on", "off", "locked", "unlocked"), fc.integer({ min: 0, max: 255 }))
      .map(([state, brightness]) => ({ entityId, state, attributes: { brightness } })),
    { nil: null },
  );

const snapshotArb: fc.Arbitrary<Snapshot> = fc
  .tuple(...ENTITIES.map(stateArb))
  .map((states) => Object.fromEntries(ENTITIES.map((id, i) => [id, states[i]!])));

describe("planScene equivalence property", () => {
  it("Feature: time-travel, Property 11: planScene is equivalent to planRewind on the scene's sha", async () => {
    // **Validates: Requirements 4.7, 4.9**
    await fc.assert(
      fc.asyncProperty(
        fc.array(snapshotArb, { minLength: 1, maxLength: 8 }),
        fc.nat(),
        async (history, pick) => {
          const engine = fakeEngine(history);
          const log = await engine.getLog(50);
          const sha = log[pick % log.length]!.sha;
          const git = fakeTagGit((s) => log.some((l) => l.sha === s));
          const tt = createTimeTravel({} as never, engine, git);
          await tt.saveScene("scene-1", sha);
          const viaScene = await tt.planScene("scene-1");
          const viaSha = await tt.planRewind(sha);
          expect(viaScene.targetSha).toBe(viaSha.targetSha);
          expect(viaScene.targetSha).toBe(sha);
          expect(viaScene.actions).toEqual(viaSha.actions);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("real git example: planScene matches planRewind on the scene's sha", async () => {
    await withTempDir(async (tmp) => {
      const sim = new SimulatorAdapter();
      const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
      await engine.start();
      try {
        const git = simpleGit({ baseDir: join(tmp, "house-repo") });
        const tt = createTimeTravel(sim, engine, git);
        await sim.trigger("light.attic", { state: "on", attributes: { brightness: 100 } }, "user");
        await engine.flush();
        await sim.trigger("light.attic", { state: "off", attributes: { brightness: 0 } }, "user");
        await engine.flush();
        const log = await engine.getLog(50);
        const sha = log[log.length - 1]!.sha;
        await tt.saveScene("scene-a", sha);
        const viaScene = await tt.planScene("scene-a");
        const viaSha = await tt.planRewind(sha);
        expect(viaScene.targetSha).toBe(sha);
        expect(viaScene.actions).toEqual(viaSha.actions);
      } finally {
        await engine.stop();
      }
    });
  }, 120_000);
});
