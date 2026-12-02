/**
 * Base URL for every request, including the EventSource. VITE_API_URL wins when set.
 * Otherwise it is "" (relative, same origin) in production builds, where the daemon
 * serves the UI, and http://localhost:4000 in dev.
 */
export const API_URL: string = (
  import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? "http://localhost:4000" : "")
).replace(/\/+$/, "");

export interface Entity {
  entityId: string;
  state: string;
  attributes: Record<string, unknown>;
}
export type Cause = "user" | "automation" | "ghost" | "mixed";
export interface LogEntry {
  sha: string;
  message: string;
  cause: Cause;
  at: string;
}
export type PlanStatus = "will_apply" | "needs_approval" | "unsupported";
export interface PlanAction {
  entityId: string;
  from: Entity | null;
  to: Entity | null;
  status: PlanStatus;
  reason?: string;
}
export interface RewindPlan {
  targetSha: string;
  headSha: string;
  actions: PlanAction[];
}
export interface PlanResponse {
  planId: string;
  plan: RewindPlan;
}
export interface ActionResult {
  entityId: string;
  outcome: "applied" | "failed" | "skipped";
  error?: string;
}
export interface RewindResult {
  actions: ActionResult[];
  tag: string | null;
  sha: string;
}
export interface Scene {
  name: string;
  sha: string;
  date: string;
}
export type PlanTarget = { sha: string } | { scene: string };

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const NETWORK_DOWN = "I can't reach the house. Is the daemon running on port 4000?";
export const STALE_MESSAGE = "The house moved on while you were thinking. Let me re-read it.";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

async function request<T>(path: string, init?: { method: "POST"; body: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: init?.method ?? "GET",
      headers: init ? { "Content-Type": "application/json" } : undefined,
      body: init ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiFailure(0, "network", NETWORK_DOWN);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code = isRecord(data) && typeof data.error === "string" ? data.error : "error";
    const message =
      isRecord(data) && typeof data.message === "string"
        ? data.message
        : "Something spooky happened. Try again in a moment.";
    throw new ApiFailure(res.status, code, message);
  }
  return data as T;
}

export interface HouseSnapshot {
  entities: Entity[];
  /** True only when the daemon runs the simulator. Older daemons omit it (treated as unknown). */
  simulator?: boolean;
}
export const getHouse = (): Promise<HouseSnapshot> => request<HouseSnapshot>("/api/state");
export const getState = async (): Promise<Entity[]> => (await getHouse()).entities;
/** Simulator only: puts the pretend house back to its seeded state. Never touches real devices. */
export const resetDemo = (): Promise<{ ok: boolean; changed: string[] }> =>
  request("/api/sim/reset", { method: "POST", body: {} });
export const getLog = async (limit = 100): Promise<LogEntry[]> =>
  (await request<{ commits: LogEntry[] }>(`/api/log?limit=${limit}`)).commits;
export const getScenes = async (): Promise<Scene[]> =>
  (await request<{ scenes: Scene[] }>("/api/scenes")).scenes;
export const planRewind = (target: PlanTarget): Promise<PlanResponse> =>
  request<PlanResponse>("/api/rewind/plan", { method: "POST", body: target });
export const applyRewind = async (planId: string, approvals: string[]): Promise<RewindResult> =>
  (await request<{ result: RewindResult }>("/api/rewind/apply", { method: "POST", body: { planId, approvals } }))
    .result;
export const saveScene = (name: string, sha: string): Promise<{ scene: { name: string; sha: string } }> =>
  request("/api/scenes", { method: "POST", body: { name, sha } });
export const trigger = (
  entityId: string,
  state: string,
  attributes?: Record<string, unknown>,
): Promise<{ ok: boolean }> =>
  request("/api/sim/trigger", { method: "POST", body: { entityId, state, ...(attributes ? { attributes } : {}) } });

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something spooky happened. Try again in a moment.";
}

export function subjectOf(message: string): string {
  const line = message.split("\n")[0] ?? message;
  return line.trim() === "" ? "(a silent moment)" : line;
}

export function describeState(e: Entity | null): string {
  if (e === null) return "not there";
  const t = e.attributes["temperature"];
  return typeof t === "number" ? `${e.state} (${t}\u00B0)` : e.state;
}
