import { createRuntime, loadEnv } from "./runtime.js";

/**
 * Fills the house history with a short story, then saves the "movie-night"
 * scene. Re-running is safe: when the scene already exists the seed does
 * nothing and says so.
 */
async function seed(): Promise<void> {
  loadEnv();
  const rt = await createRuntime({ adapter: "simulator", batchWindowMs: 1 });
  if (!rt.sim) throw new Error("Seeding needs the simulator adapter.");
  const sim = rt.sim;
  await rt.start();
  try {
    const existing = await rt.timeTravel.listScenes();
    if (existing.some((s) => s.name === "movie-night")) {
      console.log('The house is already haunted with history (scene "movie-night" exists). Skipping the seed.');
      return;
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
    await rt.timeTravel.saveScene("movie-night", movieNight.sha);
    const total = (await rt.engine.getLog(500)).length;
    console.log(`Seeded the house. ${total} commits in history; scene "movie-night" saved at ${movieNight.sha.slice(0, 7)}.`);
  } finally {
    await rt.stop();
  }
}

seed().catch((err: unknown) => {
  console.error(`Seed failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
