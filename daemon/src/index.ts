import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApi, type ApiDeps } from "../api/index.js";
import { createRuntime, loadEnv, type Runtime, type RuntimeOptions } from "./runtime.js";

export { buildApi } from "../api/index.js";
export type { ApiDeps } from "../api/index.js";

/** Builds the Fastify app for a runtime. Tests use this with inject(). */
export function createServer(
  runtime: Runtime,
  extra: Partial<Pick<ApiDeps, "logger" | "corsOrigin" | "headPollMs" | "maxPlans">> = {},
): Promise<FastifyInstance> {
  return buildApi({
    adapter: runtime.adapter,
    engine: runtime.engine,
    timeTravel: runtime.timeTravel,
    ...(runtime.sim ? { sim: runtime.sim } : {}),
    ...extra,
  });
}

export async function main(opts: RuntimeOptions = {}): Promise<void> {
  loadEnv();
  const port = Number(process.env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a number from 1 to 65535, got "${String(process.env.PORT)}".`);
  }
  const runtime = await createRuntime(opts);
  await runtime.start();
  const app = await createServer(runtime, { logger: { level: "info" } });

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

  await app.listen({ port, host: "127.0.0.1" });
  console.log(
    `Commit Your House daemon haunting http://localhost:${port} (adapter: ${runtime.adapterKind}, data: ${runtime.dataDir})`,
  );
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err: unknown) => {
    console.error(`Could not start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
