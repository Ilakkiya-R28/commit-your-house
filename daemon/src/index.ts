import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApi, type ApiDeps } from "../api/index.js";
import { createRuntime, loadEnv, projectRoot, type Runtime, type RuntimeOptions } from "./runtime.js";
import { ensureSeeded } from "./seed-data.js";

export { buildApi } from "../api/index.js";
export type { ApiDeps } from "../api/index.js";

/** Builds the Fastify app for a runtime. Tests use this with inject(). */
export function createServer(
  runtime: Runtime,
  extra: Partial<Pick<ApiDeps, "logger" | "corsOrigin" | "webDist" | "headPollMs" | "maxPlans">> = {},
): Promise<FastifyInstance> {
  return buildApi({
    adapter: runtime.adapter,
    engine: runtime.engine,
    timeTravel: runtime.timeTravel,
    ...(runtime.sim ? { sim: runtime.sim } : {}),
    ...extra,
  });
}

/**
 * Folder with the built web UI, or undefined. WEB_DIST (relative to the project
 * root) wins; when it is unset, web/dist is used if it exists.
 */
export function resolveWebDist(): string | undefined {
  const raw = process.env.WEB_DIST;
  const dir =
    raw !== undefined && raw !== ""
      ? isAbsolute(raw)
        ? raw
        : resolve(projectRoot, raw)
      : join(projectRoot, "web", "dist");
  return existsSync(dir) && statSync(dir).isDirectory() && existsSync(join(dir, "index.html")) ? dir : undefined;
}

export async function main(opts: RuntimeOptions = {}): Promise<void> {
  loadEnv();
  const port = Number(process.env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a number from 1 to 65535, got "${String(process.env.PORT)}".`);
  }
  const runtime = await createRuntime(opts);
  await runtime.start();
  if (runtime.adapterKind === "simulator") {
    try {
      const seeded = await ensureSeeded(runtime);
      console.log(
        seeded.seeded
          ? `Seeded the demo house: ${seeded.commits} commits and the "movie-night" scene.`
          : `Demo seed skipped (${seeded.reason}).`,
      );
    } catch (err) {
      console.error(`Auto-seed failed, serving anyway: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const host = process.env.HOST !== undefined && process.env.HOST !== "" ? process.env.HOST : "0.0.0.0";
  const webDist = resolveWebDist();
  const corsOrigin = process.env.CORS_ORIGIN;
  const app = await createServer(runtime, {
    logger: { level: "info" },
    ...(corsOrigin !== undefined ? { corsOrigin } : {}),
    ...(webDist !== undefined ? { webDist } : {}),
  });

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log(`${signal} received. The ghost is tucking the house in...`);
    try {
      await app.close();
      await runtime.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port, host });
  console.log(
    `Commit Your House daemon haunting ${host}:${port} (adapter: ${runtime.adapterKind}, data: ${runtime.dataDir}, web: ${webDist ?? "API only"})`,
  );
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err: unknown) => {
    console.error(`Could not start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
