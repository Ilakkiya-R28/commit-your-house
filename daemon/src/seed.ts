import { createRuntime, loadEnv } from "./runtime.js";
import { SEED_SCENE, seedHouse } from "./seed-data.js";

/**
 * Fills the house history with a short story, then saves the "movie-night"
 * scene. Re-running is safe: when the scene already exists the seed does
 * nothing and says so.
 */
async function seed(): Promise<void> {
  loadEnv();
  const rt = await createRuntime({ adapter: "simulator", batchWindowMs: 1 });
  await rt.start();
  try {
    const result = await seedHouse(rt);
    if (!result.seeded) {
      console.log(`The house is already haunted with history (scene "${SEED_SCENE}" exists). Skipping the seed.`);
      return;
    }
    console.log(
      `Seeded the house. ${result.commits} commits in history; scene "${SEED_SCENE}" saved at ${result.sha.slice(0, 7)}.`,
    );
  } finally {
    await rt.stop();
  }
}

seed().catch((err: unknown) => {
  console.error(`Seed failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
