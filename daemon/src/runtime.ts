import { existsSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { simpleGit } from "simple-git";
import { HaAdapter } from "../adapters/ha/index.js";
import { SimulatorAdapter } from "../adapters/simulator/index.js";
import type { DeviceAdapter } from "../adapters/types.js";
import { createCommitEngine } from "../commit-engine/index.js";
import type { CommitEngine } from "../commit-engine/types.js";
import { createTimeTravel, type TimeTravel } from "../time-travel/index.js";

const daemonDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The project root, one level above daemon/. */
export const projectRoot = resolve(daemonDir, "..");

/** Loads .env from the project root, then from the current directory (existing variables win). */
export function loadEnv(): void {
  dotenv.config({ path: join(projectRoot, ".env") });
  dotenv.config();
}

/** DATA_DIR resolved against the project root, so `dev` and `seed` always share one repo. */
export function resolveDataDir(): string {
  const raw = process.env.DATA_DIR;
  if (raw === undefined || raw === "") return join(projectRoot, "data");
  return isAbsolute(raw) ? raw : resolve(projectRoot, raw);
}

export interface Runtime {
  adapterKind: "simulator" | "ha";
  adapter: DeviceAdapter;
  sim?: SimulatorAdapter;
  engine: CommitEngine;
  timeTravel: TimeTravel;
  dataDir: string;
  /** Starts the adapter (when it has a connection) and the commit engine. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface RuntimeOptions {
  adapter?: string;
  dataDir?: string;
  batchWindowMs?: number;
}

/**
 * Brings the in-memory simulator in line with the last committed state, so a
 * restart continues from the history on disk. Runs before the engine starts,
 * so these silent updates are not committed again.
 */
async function hydrateSimulator(
  sim: SimulatorAdapter,
  engine: CommitEngine,
  repoPath: string,
): Promise<void> {
  if (!existsSync(join(repoPath, ".git"))) return;
  try {
    const head = (await engine.getLog(1))[0];
    if (head === undefined) return;
    for (const e of await engine.readStateAt(head.sha)) {
      try {
        await sim.trigger(e.entityId, { state: e.state, attributes: e.attributes }, "ghost");
      } catch {
        // Entity from the repo is not part of the simulated house; skip it.
      }
    }
  } catch (err) {
    console.warn(
      `Could not restore the simulator from existing history: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function createRuntime(opts: RuntimeOptions = {}): Promise<Runtime> {
  const kind = (opts.adapter ?? process.env.ADAPTER ?? "simulator").toLowerCase();
  if (kind !== "simulator" && kind !== "ha") {
    throw new Error(`Unknown ADAPTER "${kind}". Use "simulator" or "ha".`);
  }
  const dataDir = opts.dataDir ?? resolveDataDir();
  let adapter: DeviceAdapter;
  let sim: SimulatorAdapter | undefined;
  let ha: HaAdapter | undefined;
  if (kind === "ha") {
    const url = process.env.HA_URL;
    const token = process.env.HA_TOKEN;
    if (!url || !token) {
      throw new Error("ADAPTER=ha needs HA_URL and HA_TOKEN in your .env.");
    }
    ha = new HaAdapter({ url, token });
    adapter = ha;
  } else {
    sim = new SimulatorAdapter();
    adapter = sim;
  }
  const engine = createCommitEngine(adapter, {
    dataDir,
    ...(opts.batchWindowMs !== undefined ? { batchWindowMs: opts.batchWindowMs } : {}),
  });
  const repoPath = join(dataDir, "house-repo");
  mkdirSync(repoPath, { recursive: true }); // simple-git needs the directory to exist\n  const git = simpleGit({ baseDir: repoPath });
  const git = simpleGit({ baseDir: repoPath });
  const timeTravel = createTimeTravel(adapter, engine, git);
  return {
    adapterKind: kind,
    adapter,
    ...(sim ? { sim } : {}),
    engine,
    timeTravel,
    dataDir,
    async start() {
      if (ha) await ha.start();
      if (sim) await hydrateSimulator(sim, engine, repoPath);
      await engine.start();
    },
    async stop() {
      await engine.stop();
      ha?.stop();
    },
  };
}
