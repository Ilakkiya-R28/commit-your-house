import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import type { DeviceAdapter } from "../adapters/types.js";
import { createCommitEngine } from "../commit-engine/index.js";
import * as readApi from "../commit-engine/read-api.js";
import { withTempDir } from "./helpers/tmp.js";

const IDENT = ["-c", "user.name=T", "-c", "user.email=t@localhost"];

/** A git stand-in that fails the test if the repo is touched. */
const untouchable = {
  raw: () => {
    throw new Error("repo was touched");
  },
} as unknown as SimpleGit;

async function snapshot(repo: string): Promise<Record<string, string>> {
  const git = simpleGit({ baseDir: repo });
  const safe = (args: string[]) => git.raw(args).catch(() => "");
  const files = (await safe(["ls-files", "-s"])) + (await safe(["ls-files", "--others"]));
  const tree: string[] = [];
  for (const f of files.split("\n").filter(Boolean)) {
    const path = f.includes("\t") ? f.split("\t")[1]! : f;
    tree.push(`${path}=${await readFile(join(repo, path), "utf8").catch(() => "<missing>")}`);
  }
  return {
    refs: await safe(["show-ref"]),
    head: await safe(["rev-parse", "HEAD"]),
    index: await safe(["ls-files", "-s"]),
    status: await safe(["status", "--porcelain"]),
    objects: await safe(["count-objects", "-v"]),
    tree: tree.join("\n"),
  };
}

async function writeEntity(repo: string, id: string, state: string): Promise<void> {
  const [domain, name] = id.split(".");
  const p = join(repo, "house", domain!, `${name}.json`);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify({ entityId: id, state, attributes: {} }, null, 2) + "\n");
}

async function commitAll(repo: string, msg: string): Promise<string> {
  const git = simpleGit({ baseDir: repo });
  await git.raw(["add", "-A", "house"]);
  await git.raw([...IDENT, "commit", "-m", msg]);
  return (await git.raw(["rev-parse", "HEAD"])).trim();
}

describe("read API", () => {
  // One simulator-backed repo with a single "Initial snapshot" commit, shared by read-only tests.
  let sharedDir: string;
  let shared: ReturnType<typeof createCommitEngine>;
  let sharedHead: string;
  beforeAll(async () => {
    sharedDir = await mkdtemp(join(tmpdir(), "commit-engine-"));
    shared = createCommitEngine(new SimulatorAdapter(), { dataDir: sharedDir, batchWindowMs: 1 });
    await shared.start();
    await shared.stop();
    sharedHead = (await shared.getLog(1))[0]!.sha;
  });
  afterAll(async () => {
    await rm(sharedDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  describe("getLog", () => {
    it("rejects invalid limits with RangeError without touching the repo", async () => {
      for (const bad of [0, -1, 1.5, Number.NaN, "5", null, undefined, 10_001, Infinity]) {
        await expect(readApi.getLog(untouchable, bad as unknown as number)).rejects.toBeInstanceOf(RangeError);
      }
    });

    it("accepts boundary limits 1 and 10000", async () => {
      await expect(shared.getLog(1)).resolves.toHaveLength(1);
      await expect(shared.getLog(10_000)).resolves.toHaveLength(1);
    });

    it("returns an empty list for a repo with no commits", async () => {
      await withTempDir(async (tmp) => {
        await simpleGit({ baseDir: tmp }).init();
        expect(await readApi.getLog(simpleGit({ baseDir: tmp }), 10)).toEqual([]);
      });
    });

    it("returns newest-first entries and honors the limit", async () => {
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        await sim.trigger("light.attic", { state: "on" }, "user");
        await engine.stop(); // flush
        const engine2 = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine2.start();
        await sim.trigger("lock.front_door", { state: "unlocked" }, "automation");
        await engine2.stop();

        const all = await engine2.getLog(100);
        expect(all).toHaveLength(3);
        expect(all[2]!.message).toBe("Initial snapshot");
        expect(all[0]!.message).toContain("lock.front_door");
        expect(all[1]!.message).toContain("light.attic");
        expect(all[0]!.cause).toBe("automation");
        expect(all[1]!.cause).toBe("user");
        expect(all[2]!.cause).toBe("automation");
        for (const e of all) {
          expect(e.sha).toMatch(/^[0-9a-f]{40}$/);
          expect(new Date(e.at).toISOString()).toBe(e.at);
        }

        const two = await engine2.getLog(2);
        expect(two.map((e) => e.sha)).toEqual(all.slice(0, 2).map((e) => e.sha));
      });
    });
  });

  describe("readStateAt", () => {
    it("returns states sorted by entityId", async () => {
      const states = await shared.readStateAt(sharedHead);
      const ids = states.map((s) => s.entityId);
      expect(ids.length).toBeGreaterThan(1);
      expect(ids).toEqual([...ids].sort());
      expect(states.find((s) => s.entityId === "light.attic")).toEqual({
        entityId: "light.attic",
        state: "off",
        attributes: { brightness: 0 },
      });
    });

    it("returns an empty list for a commit with no entities", async () => {
      await withTempDir(async (tmp) => {
        const adapter: DeviceAdapter = {
          getAllStates: async () => [],
          onChange: () => undefined,
          applyState: async () => undefined,
        };
        const engine = createCommitEngine(adapter, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        await engine.stop();
        const [head] = await engine.getLog(1);
        expect(await engine.readStateAt(head!.sha)).toEqual([]);
      });
    });

    it("rejects bad or nonexistent shas with an Error including the sha", async () => {
      const missing = "0123456789abcdef0123456789abcdef01234567";
      for (const bad of ["not-a-sha", "abc123", "", missing, "HEAD"]) {
        const err = await shared.readStateAt(bad).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain(bad);
      }
    });
  });

  describe("diffStates", () => {
    it("reports add/remove/change sorted by entityId and omits identical entities", async () => {
      await withTempDir(async (tmp) => {
        const repo = join(tmp, "repo");
        await mkdir(repo, { recursive: true });
        await simpleGit({ baseDir: repo }).init();
        await writeEntity(repo, "light.same", "on");
        await writeEntity(repo, "light.changed", "off");
        await writeEntity(repo, "switch.removed", "on");
        const a = await commitAll(repo, "A");
        await writeEntity(repo, "light.changed", "on");
        await rm(join(repo, "house", "switch", "removed.json"));
        await writeEntity(repo, "climate.added", "heat");
        const b = await commitAll(repo, "B");

        const git = simpleGit({ baseDir: repo });
        const diff = await readApi.diffStates(git, a, b);
        expect(diff).toEqual([
          {
            entityId: "climate.added",
            before: null,
            after: { entityId: "climate.added", state: "heat", attributes: {} },
          },
          {
            entityId: "light.changed",
            before: { entityId: "light.changed", state: "off", attributes: {} },
            after: { entityId: "light.changed", state: "on", attributes: {} },
          },
          {
            entityId: "switch.removed",
            before: { entityId: "switch.removed", state: "on", attributes: {} },
            after: null,
          },
        ]);

        const reverse = await readApi.diffStates(git, b, a);
        expect(reverse.map((d) => d.entityId)).toEqual(["climate.added", "light.changed", "switch.removed"]);
        expect(reverse[0]).toMatchObject({ before: { state: "heat" }, after: null });
        expect(await readApi.diffStates(git, a, a)).toEqual([]);
      });
    });

    it("rejects a bad sha with an Error including the sha", async () => {
      await expect(shared.diffStates(sharedHead, "bogus-sha")).rejects.toThrow(/bogus-sha/);
      await expect(shared.diffStates("deadbeef", sharedHead)).rejects.toThrow(/deadbeef/);
    });
  });

  describe("repo immutability", () => {
    it("leaves refs, index and working tree unchanged after successful and failing calls", async () => {
      await withTempDir(async (tmp) => {
        const sim = new SimulatorAdapter();
        const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
        await engine.start();
        await sim.trigger("light.attic", { state: "on" });
        await engine.stop();
        const repo = join(tmp, "house-repo");
        // Leave an uncommitted modification and an untracked file in place.
        await writeEntity(repo, "light.attic", "dirty");
        await writeEntity(repo, "light.untracked", "on");

        const before = await snapshot(repo);
        const log = await engine.getLog(10);
        const shaNew = log[0]!.sha;
        const shaOld = log[log.length - 1]!.sha;
        await engine.readStateAt(shaNew);
        await engine.diffStates(shaOld, shaNew);
        await engine.getLog(0).catch(() => undefined);
        await engine.readStateAt("nope").catch(() => undefined);
        await engine.diffStates(shaOld, "f".repeat(40)).catch(() => undefined);
        expect(await snapshot(repo)).toEqual(before);
      });
    });
  });
});
