import type { Runtime } from "./runtime.js";

export const SEED_SCENE = "movie-night";

export type SeedResult =
  | { seeded: true; commits: number; sha: string }
  | { seeded: false; reason: string };

/** True when the "movie-night" scene already exists. */
async function hasSeedScene(rt: Runtime): Promise<boolean> {
  return (await rt.timeTravel.listScenes()).some((s) => s.name === SEED_SCENE);
}

/**
 * Fills the house history with a short story, then saves the "movie-night"
 * scene. Safe to re-run: when the scene already exists it does nothing.
 * The runtime must already be started and must use the simulator.
 */
export async function seedHouse(rt: Runtime): Promise<SeedResult> {
  if (!rt.sim) throw new Error("Seeding needs the simulator adapter.");
  const sim = rt.sim;
  if (await hasSeedScene(rt)) {
    return { seeded: false, reason: `scene "${SEED_SCENE}" exists` };
  }
  const step = async (entityId: string, state: string, attributes?: Record<string, unknown>) => {
    await sim.trigger(entityId, { state, ...(attributes ? { attributes } : {}) }, "user");
    await rt.engine.flush();
  };
  await step("light.crypt_kitchen", "on", { brightness: 200 });
  await step("climate.thermostat", "heat", { temperature: 22 });
  await step("lock.front_door", "unlocked");
  await step("lock.front_door", "locked");
  await step("light.attic", "on", { brightness: 150 });
  await step("light.attic", "off", { brightness: 0 });
  await step("light.seance_room", "on", { brightness: 80 });
  await step("light.crypt_kitchen", "off", { brightness: 0 });
  const movieNight = (await rt.engine.getLog(1))[0];
  if (!movieNight) throw new Error("No commits were created.");
  await step("climate.thermostat", "heat", { temperature: 19 });
  await rt.timeTravel.saveScene(SEED_SCENE, movieNight.sha);
  const commits = (await rt.engine.getLog(500)).length;
  return { seeded: true, commits, sha: movieNight.sha };
}

/**
 * Seeds the simulator house when its history is empty or the seed scene is
 * missing. Never seeds any other adapter.
 */
export async function ensureSeeded(rt: Runtime): Promise<SeedResult> {
  if (rt.adapterKind !== "simulator" || !rt.sim) {
    return { seeded: false, reason: "not the simulator adapter" };
  }
  const empty = (await rt.engine.getLog(1)).length === 0;
  if (!empty && (await hasSeedScene(rt))) {
    return { seeded: false, reason: "already seeded" };
  }
  return seedHouse(rt);
}
