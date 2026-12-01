import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { simpleGit } from "simple-git";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SimulatorAdapter } from "../adapters/simulator/simulator-adapter.js";
import type { DeviceAdapter } from "../adapters/types.js";
import { createCommitEngine } from "../commit-engine/index.js";
import { withTempDir } from "./helpers/tmp.js";

const TOKEN = "super-secret-token-value";

async function commits(repo: string): Promise<string[]> {
  const out = await simpleGit({ baseDir: repo }).raw(["log", "--format=%H"]).catch(() => "");
  return out.split("\n").filter(Boolean);
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

describe("commit-engine repo lifecycle", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("creates DATA_DIR with missing parents, runs git init, and writes the initial snapshot", async () => {
    await withTempDir(async (tmp) => {
      const dataDir = join(tmp, "a", "b", "data");
      const engine = createCommitEngine(new SimulatorAdapter(), { dataDir, batchWindowMs: 1 });
      await engine.start();
      await engine.stop();

      const repo = join(dataDir, "house-repo");
      expect(await exists(join(repo, ".git"))).toBe(true);
      const shas = await commits(repo);
      expect(shas).toHaveLength(1);
      const msg = await simpleGit({ baseDir: repo }).raw(["log", "-1", "--format=%B"]);
      expect(msg.split("\n")[0]).toBe("Initial snapshot");
      expect(msg).toContain("Cause: automation");
      const json = JSON.parse(await readFile(join(repo, "house", "light", "attic.json"), "utf8"));
      expect(json).toEqual({ entityId: "light.attic", state: "off", attributes: { brightness: 0 } });
      expect(await exists(join(repo, "house", "lock", "front_door.json"))).toBe(true);
    });
  });

  it("reuses an existing repo without creating commits or changing hashes", async () => {
    await withTempDir(async (tmp) => {
      const repo = join(tmp, "house-repo");
      const first = createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: 1 });
      await first.start();
      await first.stop();
      const before = await commits(repo);

      const second = createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: 1 });
      await second.start();
      await second.stop();
      expect(await commits(repo)).toEqual(before);
    });
  });

  it("creates a single 'Initial snapshot' commit even when the adapter has no entities", async () => {
    await withTempDir(async (tmp) => {
      const adapter: DeviceAdapter = {
        getAllStates: async () => [],
        onChange: () => undefined,
        applyState: async () => undefined,
      };
      const engine = createCommitEngine(adapter, { dataDir: tmp, batchWindowMs: 1 });
      await engine.start();
      await engine.stop();
      const repo = join(tmp, "house-repo");
      const shas = await commits(repo);
      expect(shas).toHaveLength(1);
      const msg = await simpleGit({ baseDir: repo }).raw(["log", "-1", "--format=%B"]);
      expect(msg.split("\n")[0]).toBe("Initial snapshot");
    });
  });

  it("uses the fixed identity regardless of global git config", async () => {
    await withTempDir(async (tmp) => {
      const home = join(tmp, "home");
      await mkdir(home, { recursive: true });
      await writeFile(join(home, ".gitconfig"), "[user]\n\tname = Someone Else\n\temail = else@example.com\n");
      vi.stubEnv("HOME", home);
      vi.stubEnv("USERPROFILE", home);
      vi.stubEnv("XDG_CONFIG_HOME", join(home, "xdg"));

      const sim = new SimulatorAdapter();
      const dataDir = join(tmp, "data");
      const engine = createCommitEngine(sim, { dataDir, batchWindowMs: 1 });
      await engine.start();
      await sim.trigger("light.attic", { state: "on" });
      await engine.stop();

      const repo = join(dataDir, "house-repo");
      const out = await simpleGit({ baseDir: repo }).raw(["log", "--format=%an <%ae>|%cn <%ce>"]);
      const lines = out.split("\n").filter(Boolean);
      expect(lines).toHaveLength(2);
      for (const l of lines) {
        expect(l).toBe("Commit Your House <house@localhost>|Commit Your House <house@localhost>");
      }
    });
  });

  it("redacts HA_TOKEN in the entity file and commit message", async () => {
    await withTempDir(async (tmp) => {
      const sim = new SimulatorAdapter();
      const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1, haToken: TOKEN });
      await engine.start();
      await sim.trigger("light.attic", { state: TOKEN, attributes: { secret: TOKEN, brightness: 5 } });
      await engine.stop();

      const repo = join(tmp, "house-repo");
      const file = await readFile(join(repo, "house", "light", "attic.json"), "utf8");
      // Only attribute values are redacted in files; the state string is left as is.
      expect(JSON.parse(file).attributes.secret).toBe("[redacted]");
      expect(JSON.parse(file).attributes.brightness).toBe(5);
      const msg = await simpleGit({ baseDir: repo }).raw(["log", "-1", "--format=%B"]);
      expect(msg).not.toContain(TOKEN);
      expect(await commits(repo)).toHaveLength(2);
    });
  });

  it("rejects invalid batchWindowMs synchronously", async () => {
    await withTempDir(async (tmp) => {
      for (const bad of [0, -1, 60_001, 1.5, Number.NaN, Infinity]) {
        expect(() => createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: bad })).toThrow(
          RangeError,
        );
      }
      expect(() => createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: 1 })).not.toThrow();
      expect(() => createCommitEngine(new SimulatorAdapter(), { dataDir: tmp, batchWindowMs: 60_000 })).not.toThrow();
      // Nothing was created by the rejected constructions.
      expect(await exists(join(tmp, "house-repo"))).toBe(false);
    });
  });

  it("skips the commit when a batch leaves files byte-identical", async () => {
    await withTempDir(async (tmp) => {
      const sim = new SimulatorAdapter();
      const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
      await engine.start();
      // Only a volatile attribute changes, so the serialized file is unchanged.
      await sim.trigger("light.attic", { attributes: { last_updated: "2024-01-01T00:00:00Z" } });
      await engine.stop();
      expect(await commits(join(tmp, "house-repo"))).toHaveLength(1);
    });
  });

  it("ignores changes arriving after stop()", async () => {
    await withTempDir(async (tmp) => {
      const sim = new SimulatorAdapter();
      const engine = createCommitEngine(sim, { dataDir: tmp, batchWindowMs: 1 });
      await engine.start();
      await engine.stop();
      await sim.trigger("light.attic", { state: "on" });
      await new Promise((r) => setTimeout(r, 50));
      await engine.stop();

      const repo = join(tmp, "house-repo");
      expect(await commits(repo)).toHaveLength(1);
      const json = JSON.parse(await readFile(join(repo, "house", "light", "attic.json"), "utf8"));
      expect(json.state).toBe("off");
    });
  });
});
