import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { DEMO_HOUSE, type SimulatorAdapter } from "../adapters/simulator/index.js";
import { isRealChange } from "../adapters/shared/filter.js";
import type { DeviceAdapter } from "../adapters/types.js";
import type { CommitEngine, LogEntry } from "../commit-engine/types.js";
import type { RewindPlan, TimeTravel } from "../time-travel/index.js";
import { SCENE_NAME_PATTERN } from "../time-travel/tags.js";

export interface ApiDeps {
  adapter: DeviceAdapter;
  engine: CommitEngine;
  timeTravel: TimeTravel;
  /** Present only for ADAPTER=simulator. Enables /api/sim/* routes. */
  sim?: SimulatorAdapter;
  /** Allowed origin(s), comma-separated. Empty string disables CORS (same-origin). Default http://localhost:5173. */
  corsOrigin?: string;
  /** Folder with the built web UI. When set, it is served at "/" with an SPA fallback. */
  webDist?: string;
  logger?: FastifyServerOptions["logger"];
  /** How often the stream checks for a new commit while someone is listening. */
  headPollMs?: number;
  /** Max stored plans before the oldest is evicted. */
  maxPlans?: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const SHA = /^[0-9a-f]{7,64}$/i;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function bad(message: string): ApiError {
  return new ApiError(400, "bad_request", message);
}

function parseSha(v: unknown, what = "sha"): string {
  if (typeof v !== "string" || !SHA.test(v)) {
    throw bad(`That ${what} doesn't look like a commit id. Copy one from the haunted history.`);
  }
  return v;
}

export async function buildApi(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  const origins = (deps.corsOrigin ?? "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o !== "");
  if (origins.length > 0) {
    await app.register(cors, {
      origin: origins.length === 1 ? (origins[0] as string) : origins,
      methods: ["GET", "POST", "OPTIONS"],
    });
  }
  const spaIndex = deps.webDist !== undefined ? "index.html" : null;
  if (deps.webDist !== undefined) {
    await app.register(fastifyStatic, {
      root: deps.webDist,
      wildcard: false,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        const p = filePath.replace(/\\/g, "/");
        res.setHeader(
          "Cache-Control",
          p.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        );
      },
    });
  }

  /** The request origin when it is allowed, else the first configured origin, else null (same-origin). */
  function allowOrigin(requestOrigin: string | undefined): string | null {
    if (requestOrigin !== undefined && origins.includes(requestOrigin)) return requestOrigin;
    return origins[0] ?? null;
  }
  const maxPlans = deps.maxPlans ?? 50;
  const plans = new Map<string, RewindPlan>();
  function storePlan(plan: RewindPlan): string {
    const id = randomUUID();
    plans.set(id, plan);
    while (plans.size > maxPlans) {
      const oldest = plans.keys().next().value;
      if (oldest === undefined) break;
      plans.delete(oldest);
    }
    return id;
  }

  /** Throws a 404 when the sha is not a commit in the house history. */
  async function assertCommit(sha: string): Promise<void> {
    try {
      await deps.engine.diffStates(sha, sha);
    } catch {
      throw new ApiError(404, "no_such_moment", `I searched every cobweb, but commit ${sha} isn't in this house's history.`);
    }
  }

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: err.code, message: err.message });
    }
    const e = err as { statusCode?: number; message?: string };
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(400).send({
        error: "bad_request",
        message: "I couldn't read that request. Check the JSON you sent.",
      });
    }
    // Only the message is logged, never the request, so headers and tokens stay out of logs.
    req.log.error({ msg: e.message }, "unhandled error");
    return reply.status(500).send({
      error: "internal_error",
      message: "Something spooky happened on my side. Try again in a moment.",
    });
  });

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    const accept = req.headers.accept ?? "";
    const wantsHtml = accept.includes("text/html") || accept.includes("*/*");
    const isApi = path === "/api" || path.startsWith("/api/");
    if (spaIndex !== null && !isApi && (req.method === "GET" || req.method === "HEAD") && wantsHtml) {
      return reply.header("Cache-Control", "no-cache").type("text/html; charset=utf-8").sendFile(spaIndex);
    }
    return reply.status(404).send({ error: "not_found", message: "Nothing lurks at that address." });
  });

  app.get("/api/health", async () => ({ ok: true }));

  // `simulator` tells the UI whether /api/sim/* routes exist (additive; old clients ignore it).
  app.get("/api/state", async () => ({
    entities: await deps.adapter.getAllStates(),
    simulator: deps.sim !== undefined,
  }));

  app.get("/api/log", async (req) => {
    const raw = (req.query as Record<string, unknown>).limit;
    let limit = DEFAULT_LIMIT;
    if (raw !== undefined) {
      const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(n)) throw bad("limit must be a whole number, like 50.");
      limit = Math.min(Math.max(n, 1), MAX_LIMIT);
    }
    return { commits: await deps.engine.getLog(limit) };
  });

  app.get("/api/diff/:a/:b", async (req) => {
    const { a, b } = req.params as { a: string; b: string };
    const shaA = parseSha(a);
    const shaB = parseSha(b);
    await assertCommit(shaA);
    await assertCommit(shaB);
    return { diff: await deps.engine.diffStates(shaA, shaB) };
  });

  app.post("/api/rewind/plan", async (req) => {
    const body = req.body;
    if (!isRecord(body)) throw bad("Send a JSON body with either a sha or a scene.");
    const hasSha = body.sha !== undefined;
    const hasScene = body.scene !== undefined;
    if (hasSha === hasScene) throw bad("Send exactly one of sha or scene.");
    let plan: RewindPlan;
    if (hasSha) {
      const sha = parseSha(body.sha);
      await assertCommit(sha);
      plan = await deps.timeTravel.planRewind(sha);
    } else {
      const scene = body.scene;
      if (typeof scene !== "string" || !SCENE_NAME_PATTERN.test(scene)) {
        throw bad("Scene names use lowercase letters, digits and dashes (1 to 64 characters).");
      }
      const known = await deps.timeTravel.listScenes();
      if (!known.some((s) => s.name === scene)) {
        throw new ApiError(404, "no_such_scene", `No scene called "${scene}" haunts this house.`);
      }
      plan = await deps.timeTravel.planScene(scene);
    }
    return { planId: storePlan(plan), plan };
  });

  app.post("/api/rewind/apply", async (req) => {
    const body = req.body;
    if (!isRecord(body)) throw bad("Send a JSON body with planId and approvals.");
    const { planId, approvals } = body;
    if (typeof planId !== "string" || planId === "") throw bad("planId is required.");
    if (
      approvals !== undefined &&
      (!Array.isArray(approvals) || !approvals.every((a) => typeof a === "string"))
    ) {
      throw bad("approvals must be a list of entity ids.");
    }
    // Only the stored plan is ever applied; any plan in the request body is ignored.
    const plan = plans.get(planId);
    if (plan === undefined) {
      throw new ApiError(
        404,
        "no_such_plan",
        "I don't remember that plan. Preview a fresh one before applying.",
      );
    }
    try {
      const result = await deps.timeTravel.applyRewind(plan, (approvals as string[] | undefined) ?? []);
      plans.delete(planId);
      return { result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("plan is stale")) {
        plans.delete(planId);
        throw new ApiError(
          409,
          "stale_plan",
          "The house changed since you previewed this plan. Preview it again to see what's different.",
        );
      }
      throw err;
    }
  });

  app.get("/api/scenes", async () => ({ scenes: await deps.timeTravel.listScenes() }));

  app.post("/api/scenes", async (req, reply) => {
    const body = req.body;
    if (!isRecord(body)) throw bad("Send a JSON body with name and sha.");
    const { name } = body;
    if (typeof name !== "string" || !SCENE_NAME_PATTERN.test(name)) {
      throw bad("Scene names use lowercase letters, digits and dashes (1 to 64 characters).");
    }
    const sha = parseSha(body.sha);
    await assertCommit(sha);
    try {
      await deps.timeTravel.saveScene(name, sha);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("scene already exists")) {
        throw new ApiError(409, "scene_exists", `A scene called "${name}" already exists. Pick another name.`);
      }
      throw err;
    }
    return reply.status(201).send({ scene: { name, sha } });
  });

  // Server-sent events: one "commit" event per new commit.
  const clients = new Set<(c: LogEntry) => void>();
  const closers = new Set<() => void>();
  let lastHead: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  let checking = false;
  async function checkHead(): Promise<void> {
    if (checking) return;
    checking = true;
    try {
      const head = (await deps.engine.getLog(1))[0];
      if (head !== undefined && head.sha !== lastHead) {
        const first = lastHead === null;
        lastHead = head.sha;
        if (!first) for (const send of [...clients]) send(head);
      }
    } catch {
      // Transient git error; the next tick will retry.
    } finally {
      checking = false;
    }
  }
  function stopTimer(): void {
    if (timer !== null && clients.size === 0) {
      clearInterval(timer);
      timer = null;
      lastHead = null;
    }
  }

  app.get("/api/stream", async (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      ...(allowOrigin(req.headers.origin) !== null
        ? { "Access-Control-Allow-Origin": allowOrigin(req.headers.origin) as string, Vary: "Origin" }
        : {}),
    });
    res.write("retry: 3000\n: the ghost is listening\n\n");
    const send = (c: LogEntry): void => {
      res.write(`event: commit\ndata: ${JSON.stringify(c)}\n\n`);
    };
    clients.add(send);
    if (timer === null) {
      lastHead = null;
      await checkHead();
      timer = setInterval(() => void checkHead(), deps.headPollMs ?? 1000);
    }
    const heartbeat = setInterval(() => res.write(": boo\n\n"), 25_000);
    const close = (): void => {
      clearInterval(heartbeat);
      clients.delete(send);
      closers.delete(close);
      stopTimer();
      if (!res.writableEnded) res.end();
    };
    closers.add(close);
    req.raw.on("close", close);
  });

  app.addHook("onClose", async () => {
    for (const close of [...closers]) close();
    if (timer !== null) clearInterval(timer);
    timer = null;
  });

  if (deps.sim) {
    const sim = deps.sim;
    app.post("/api/sim/trigger", async (req) => {
      const body = req.body;
      if (!isRecord(body)) throw bad("Send a JSON body with entityId and state.");
      const { entityId, state, attributes } = body;
      if (typeof entityId !== "string" || !ENTITY_ID.test(entityId)) {
        throw bad("entityId should look like light.attic.");
      }
      if (typeof state !== "string" || state === "" || state.length > 64) {
        throw bad("state must be a short, non-empty string like on or off.");
      }
      if (attributes !== undefined && !isRecord(attributes)) {
        throw bad("attributes must be an object.");
      }
      const known = (await sim.getAllStates()).some((e) => e.entityId === entityId);
      if (!known) {
        throw new ApiError(404, "no_such_device", `No device called ${entityId} lives in this house.`);
      }
      await sim.trigger(entityId, { state, ...(attributes ? { attributes } : {}) }, "user");
      return { ok: true };
    });
    // Simulator-only demo reset. It restores the PRETEND house to DEMO_HOUSE, which
    // includes protected entities such as lock.front_door. That is acceptable only
    // because these are simulated devices (this route does not exist for ADAPTER=ha).
    // History stays append-only: each restore is a NEW commit with cause "ghost".
    app.post("/api/sim/reset", async () => {
      const current = new Map((await sim.getAllStates()).map((e) => [e.entityId, e]));
      const changed: string[] = [];
      for (const seeded of DEMO_HOUSE) {
        const now = current.get(seeded.entityId) ?? null;
        if (now === null || !isRealChange(now, seeded)) continue;
        await sim.trigger(seeded.entityId, { state: seeded.state, attributes: seeded.attributes }, "ghost");
        changed.push(seeded.entityId);
      }
      if (changed.length > 0) await deps.engine.flush();
      return { ok: true, changed };
    });
  }

  return app;
}
