import { join } from "node:path";
import fc from "fast-check";
import { simpleGit } from "simple-git";
import { describe, expect, it } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import type { EntityState, StateChange } from "../adapters/types.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { formatMessage } from "../commit-engine/message.js";
import { DEFAULT_VOLATILE_ATTRIBUTES, serializeEntity } from "../commit-engine/serializer.js";
import { withTempDir } from "./helpers/tmp.js";

// Git-backed properties use few runs (numRuns 5, at most 5 events, one repo per
// run) because every real git commit spawns a process, and process spawn plus
// filesystem work is slow on Windows. Determinism is checked exhaustively by the
// pure Serializer/Message_Formatter property (100 runs, no git) plus one fixed
// real-git example.

const WINDOW_MS = 1;
// simple-git relies on real timers internally, so fake timers hang git-backed runs; real 1 ms windows are used instead.
const SETTLE_MS = 10;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const VOLATILE = [...DEFAULT_VOLATILE_ATTRIBUTES];
const ENTITIES = [
  "light.crypt_kitchen",
  "light.attic",
  "light.seance_room",
  "climate.thermostat",
  "lock.front_door",
];

interface Step {
  id: string;
  state: string;
  brightness: number;
  volatile: string | null;
  /** Wait past the Batch_Window after this change, closing the batch. */
  closeBatch: boolean;
}

const stepArb: fc.Arbitrary<Step> = fc.record({
  id: fc.constantFrom(...ENTITIES),
  state: fc.constantFrom("on", "off", "heat", "locked", "unlocked"),
  brightness: fc.integer({ min: 0, max: 5 }),
  volatile: fc.option(fc.constantFrom("a", "b", "c"), { nil: null }),
  closeBatch: fc.boolean(),
});
const stepsArb = fc.array(stepArb, { minLength: 0, maxLength: 5 });

interface RunResult {
  batches: number;
  shas: string[]; // newest first
  headState: EntityState[];
  expected: EntityState[];
  files: Record<string, string>;
  /** Commit messages newest first, with the wall-clock `At:` trailer removed. */
  messages: string[];
  nonEmptyDiffs: boolean;
}

const byId = (a: EntityState, b: EntityState) => a.entityId.localeCompare(b.entityId);
const strip = (e: EntityState): EntityState => {
  const attributes = { ...e.attributes };
  for (const v of VOLATILE) delete attributes[v];
  return { entityId: e.entityId, state: e.state, attributes };
};

/** Drives one engine over `steps` against a fresh repo and collects everything the properties check. */
async function run(steps: Step[], settleMs = SETTLE_MS): Promise<RunResult> {
  return withTempDir(async (dir) => {
    const sim = new SimulatorAdapter();
    const engine = createCommitEngine(sim, { dataDir: dir, batchWindowMs: WINDOW_MS });
    await engine.start();
    let batches = 0;
    let open = false;
    sim.onChange(() => {
      if (!open) {
        open = true;
        batches++;
      }
    });
    for (const s of steps) {
      const attributes: Record<string, unknown> = { brightness: s.brightness };
      if (s.volatile !== null) attributes.last_updated = s.volatile;
      await sim.trigger(s.id, { state: s.state, attributes });
      if (s.closeBatch) {
        await sleep(settleMs);
        open = false;
      }
    }
    await engine.stop();
    const git = simpleGit({ baseDir: join(dir, "house-repo") });
    const shas = (await git.raw(["log", "--format=%H"])).split("\n").filter(Boolean);
    const head = shas[0]!;
    const headState = (await engine.readStateAt(head)).slice().sort(byId);
    const expected = (await sim.getAllStates()).map(strip).sort(byId);
    const paths = (await git.raw(["ls-tree", "-r", "--name-only", head])).split("\n").filter(Boolean).sort();
    const files: Record<string, string> = {};
    for (const p of paths) files[p] = await git.raw(["show", `${head}:${p}`]);
    const messages = (await git.raw(["log", "--format=%B%x00"]))
      .split("\0")
      .map((m) => m.trim())
      .filter(Boolean)
      .map((m) => m.replace(/^At: .*$/m, "").trim());
    let nonEmptyDiffs = true;
    for (let i = 0; i < shas.length - 1; i++) {
      const out = await git.raw(["diff", "--name-only", shas[i + 1]!, shas[i]!]);
      if (out.trim() === "") nonEmptyDiffs = false;
    }
    return { batches, shas, headState, expected, files, messages, nonEmptyDiffs };
  });
}

// Pure generators for the Serializer / Message_Formatter determinism property.
const entityStateArb: fc.Arbitrary<EntityState> = fc.record({
  entityId: fc.constantFrom(...ENTITIES),
  state: fc.string(),
  attributes: fc.dictionary(fc.string(), fc.jsonValue()),
});
const stateChangeArb: fc.Arbitrary<StateChange> = fc.record({
  entityId: fc.constantFrom(...ENTITIES),
  oldState: fc.option(entityStateArb, { nil: null }),
  newState: entityStateArb,
  cause: fc.constantFrom("user", "automation", "ghost"),
  at: fc
    .integer({ min: 0, max: 4_102_444_800_000 })
    .map((ms) => new Date(ms).toISOString()),
});

describe("replay properties", () => {
  it(
    "Feature: commit-engine, Properties 3 and 4: replay equivalence and commit count bound (one repo per run)",
    async () => {
      // **Validates: Requirements 7.3, 7.4, 3.7**
      await fc.assert(
        fc.asyncProperty(stepsArb, async (steps) => {
          const r = await run(steps);
          // Property 3: readStateAt(HEAD) equals the simulator's final state (volatile stripped).
          expect(r.headState).toEqual(r.expected);
          // Property 4: commits after the initial snapshot <= batches, each with a non-empty diff.
          expect(r.shas.length - 1).toBeLessThanOrEqual(r.batches);
          expect(r.nonEmptyDiffs).toBe(true);
        }),
        { numRuns: 5 },
      );
    },
    60_000,
  );

  it("Feature: commit-engine, Property 5: cross-run determinism of Serializer and Message_Formatter (pure)", () => {
    // **Validates: Requirements 7.5**
    fc.assert(
      fc.property(fc.array(stateChangeArb, { minLength: 1, maxLength: 6 }), (changes) => {
        // Structured clones stand in for an independent second run receiving the same input.
        const again = structuredClone(changes);
        const filesA = changes.map((c) => serializeEntity(c.newState, VOLATILE, undefined));
        const filesB = again.map((c) => serializeEntity(c.newState, VOLATILE, undefined));
        expect(filesB).toEqual(filesA);
        expect(formatMessage(again)).toBe(formatMessage(changes));
      }),
      { numRuns: 100 },
    );
  });

  it(
    "Feature: commit-engine, Property 5 example: two real-git runs of a fixed 4-event sequence match",
    async () => {
      // **Validates: Requirements 7.5**
      const steps: Step[] = [
        { id: "light.attic", state: "on", brightness: 3, volatile: "a", closeBatch: true },
        { id: "lock.front_door", state: "locked", brightness: 0, volatile: null, closeBatch: true },
        { id: "climate.thermostat", state: "heat", brightness: 2, volatile: "b", closeBatch: true },
        { id: "light.attic", state: "off", brightness: 1, volatile: null, closeBatch: true },
      ];
      // A longer settle keeps the four batches separate on a slow machine.
      const a = await run(steps, 50);
      const b = await run(steps, 50);
      expect(Object.keys(a.files).length).toBeGreaterThan(0);
      expect(b.files).toEqual(a.files);
      // Messages differ only in the wall-clock At: trailer, which run() removes.
      expect(b.messages).toEqual(a.messages);
    },
    120_000,
  );
});
