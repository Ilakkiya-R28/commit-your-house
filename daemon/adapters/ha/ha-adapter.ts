import WebSocket from "ws";
import type { DeviceAdapter, EntityState, StateChange } from "../types.js";
import { DEFAULT_NOISY_DOMAINS, isNoisy, isRealChange } from "../shared/filter.js";
import { ContextRegistry, detectCause } from "../shared/cause.js";
import { redact } from "../shared/redact.js";
import { nextDelay } from "./backoff.js";
import { toStateChange } from "./normalize.js";
import type { RawHaEvent } from "./normalize.js";

export interface HaLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface HaAdapterOptions {
  url: string;
  token: string;
  noisyDomains?: readonly string[];
  logger?: HaLogger;
  /** Random source for backoff jitter. Defaults to Math.random. */
  random?: () => number;
}

export class HaAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HaAuthError";
  }
}

/** How long an event with an unknown context id waits while applyState calls are in flight. */
export const CONTEXT_HOLD_MS = 250;

const consoleLogger: HaLogger = {
  info: (m) => console.log(m),
  warn: (m) => console.warn(m),
  error: (m) => console.error(m),
};

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

interface RawHaStateFull {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
}

export class HaAdapter implements DeviceAdapter {
  private readonly url: string;
  private readonly token: string;
  private readonly noisyDomains: readonly string[];
  private readonly logger: HaLogger;
  private readonly random: () => number;

  private readonly callbacks: Array<(c: StateChange) => void> = [];
  private readonly registry = new ContextRegistry();
  private readonly lastKnown = new Map<string, EntityState>();
  private readonly pending = new Map<number, Pending>();
  private readonly waiters = new Set<() => void>();

  private ws: WebSocket | null = null;
  private msgId = 0;
  private inflight = 0;
  private attempt = 0;
  private stopped = false;
  private reconnecting = false;
  private hasSnapshot = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private wakeSleep: (() => void) | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(opts: HaAdapterOptions) {
    this.url = opts.url;
    this.token = opts.token;
    this.noisyDomains = opts.noisyDomains ?? DEFAULT_NOISY_DOMAINS;
    this.logger = opts.logger ?? consoleLogger;
    this.random = opts.random ?? Math.random;
  }

  // ---- public API -------------------------------------------------------

  /**
   * Connects, authenticates, subscribes and takes the initial snapshot.
   * Rejects if the first attempt fails (auth errors are HaAuthError); the
   * reconnect loop only runs after a connection has been established.
   */
  async start(): Promise<void> {
    this.stopped = false;
    try {
      await this.connectOnce();
      await this.resync();
    } catch (e) {
      this.closeSocket();
      throw this.toError(e);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.wakeSleep?.();
    this.closeSocket();
  }

  onChange(cb: (c: StateChange) => void): void {
    this.callbacks.push(cb);
  }

  async getAllStates(): Promise<EntityState[]> {
    return this.fetchStates();
  }

  async applyState(entityId: string, desired: EntityState): Promise<void> {
    const dot = entityId.indexOf(".");
    const domain = dot === -1 ? entityId : entityId.slice(0, dot);
    const service = this.serviceFor(domain, desired.state);
    const serviceData: Record<string, unknown> = { entity_id: entityId };
    if (service === "turn_on" && typeof desired.attributes?.brightness === "number") {
      serviceData.brightness = desired.attributes.brightness;
    }

    this.inflight++;
    try {
      const result = (await this.sendCommand({
        type: "call_service",
        domain,
        service,
        service_data: serviceData,
      })) as { context?: { id?: string } } | null;
      const id = result?.context?.id;
      if (id) this.registry.add(id);
    } finally {
      this.inflight--;
      this.notifyWaiters();
    }
  }

  // ---- connection -------------------------------------------------------

  private connectOnce(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ready = false;
      const settle = (err?: Error): void => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        settle(this.toError(e));
        return;
      }
      this.ws = ws;

      ws.on("message", (data) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(data)) as Record<string, unknown>;
        } catch {
          this.log("warn", "Ignoring unparseable message from Home Assistant");
          return;
        }
        switch (msg.type) {
          case "auth_required":
            ws.send(JSON.stringify({ type: "auth", access_token: this.token }));
            break;
          case "auth_ok":
            this.attempt = 0;
            this.sendCommand({ type: "subscribe_events", event_type: "state_changed" }).then(
              () => {
                ready = true;
                this.log("info", "Connected to Home Assistant");
                settle();
              },
              (e) => settle(this.toError(e)),
            );
            break;
          case "auth_invalid":
            this.stopped = true;
            this.log("error", "Home Assistant rejected the access token");
            settle(new HaAuthError("Home Assistant authentication failed"));
            ws.close();
            break;
          case "result": {
            const p = this.pending.get(msg.id as number);
            if (!p) break;
            this.pending.delete(msg.id as number);
            if (msg.success === false) {
              const m = (msg.error as { message?: string } | undefined)?.message;
              p.reject(this.makeError(m ?? "Home Assistant command failed"));
            } else {
              p.resolve(msg.result);
            }
            break;
          }
          case "event":
            this.enqueue(() => this.processEvent(msg.event as RawHaEvent));
            break;
          default:
            break;
        }
      });

      ws.on("error", (e) => {
        this.log("warn", `WebSocket error: ${this.describe(e)}`);
        settle(this.toError(e));
      });

      ws.on("close", () => {
        if (this.ws === ws) this.ws = null;
        this.rejectPending(this.makeError("Connection closed"));
        settle(this.makeError("Connection closed before ready"));
        if (ready && !this.stopped && !this.reconnecting) {
          this.log("warn", "Connection to Home Assistant dropped");
          void this.reconnectLoop();
        }
      });
    });
  }

  private async reconnectLoop(): Promise<void> {
    this.reconnecting = true;
    try {
      while (!this.stopped) {
        const delay = nextDelay(this.attempt, this.random);
        this.attempt++;
        this.log("info", `Reconnecting in ${Math.round(delay)} ms`);
        await this.sleep(delay);
        if (this.stopped) return;
        try {
          await this.connectOnce();
          await this.resync();
          return;
        } catch (e) {
          this.closeSocket();
          if (e instanceof HaAuthError) {
            this.log("error", "Authentication failed; not reconnecting");
            return;
          }
          this.log("warn", `Reconnect failed: ${this.describe(e)}`);
        }
      }
    } finally {
      this.reconnecting = false;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.wakeSleep = null;
        resolve();
      };
      this.wakeSleep = done;
      this.reconnectTimer = setTimeout(done, ms);
    });
  }

  private closeSocket(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  // ---- state ------------------------------------------------------------

  private async fetchStates(): Promise<EntityState[]> {
    const raw = (await this.sendCommand({ type: "get_states" })) as RawHaStateFull[];
    return raw.map((s) => ({
      entityId: s.entity_id,
      state: s.state,
      attributes: s.attributes ?? {},
    }));
  }

  /** Fetches all states. First call seeds lastKnown; later calls emit diffs. */
  private async resync(): Promise<void> {
    const states = await this.fetchStates();
    const first = !this.hasSnapshot;
    this.hasSnapshot = true;
    await this.enqueue(async () => {
      const seen = new Set<string>();
      const at = new Date().toISOString();
      for (const s of states) {
        seen.add(s.entityId);
        const prev = this.lastKnown.get(s.entityId) ?? null;
        this.lastKnown.set(s.entityId, s);
        if (first || isNoisy(s.entityId, this.noisyDomains) || !isRealChange(prev, s)) continue;
        this.emit({ entityId: s.entityId, oldState: prev, newState: s, cause: "automation", at });
      }
      for (const id of [...this.lastKnown.keys()]) {
        if (!seen.has(id)) this.lastKnown.delete(id);
      }
    });
  }

  // ---- events -----------------------------------------------------------

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(task).catch((e) => {
      this.log("error", `Event processing failed: ${this.describe(e)}`);
    });
    return this.chain;
  }

  private async processEvent(raw: RawHaEvent): Promise<void> {
    const normalized = toStateChange(raw);
    if (!normalized) {
      const id = raw?.data?.entity_id;
      if (id) this.lastKnown.delete(id);
      return;
    }
    const { change, contextId, userId } = normalized;
    this.lastKnown.set(change.entityId, change.newState);

    if (isNoisy(change.entityId, this.noisyDomains)) return;
    if (!isRealChange(change.oldState, change.newState)) return;

    if (contextId && this.inflight > 0 && !this.registry.has(contextId)) {
      await this.waitForContext(contextId);
    }
    const cause = detectCause({ id: contextId ?? "", user_id: userId }, this.registry);
    this.emit({ ...change, cause });
  }

  private waitForContext(id: string): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve();
      };
      const check = (): void => {
        if (this.registry.has(id) || this.inflight === 0) done();
      };
      const timer = setTimeout(done, CONTEXT_HOLD_MS);
      this.waiters.add(check);
    });
  }

  private notifyWaiters(): void {
    for (const w of [...this.waiters]) w();
  }

  private emit(change: StateChange): void {
    for (const cb of this.callbacks) {
      try {
        cb(change);
      } catch (e) {
        this.log("error", `onChange callback threw: ${this.describe(e)}`);
      }
    }
  }

  // ---- commands ---------------------------------------------------------

  private sendCommand(payload: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(this.makeError("Not connected to Home Assistant"));
    }
    const id = ++this.msgId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        ws.send(JSON.stringify({ id, ...payload }));
      } catch (e) {
        this.pending.delete(id);
        reject(this.toError(e));
      }
    });
  }

  private rejectPending(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private serviceFor(domain: string, state: string): string {
    if (domain === "lock") {
      if (state === "locked") return "lock";
      if (state === "unlocked") return "unlock";
    }
    if (state === "on") return "turn_on";
    if (state === "off") return "turn_off";
    throw this.makeError(`Cannot apply state "${state}" to domain "${domain}"`);
  }

  // ---- redaction --------------------------------------------------------

  private describe(e: unknown): string {
    let text: string;
    if (e instanceof Error) {
      const code = (e as { code?: unknown }).code;
      text = e.message || (typeof code === "string" ? code : e.name);
    } else {
      text = String(e);
    }
    return redact(text, this.token);
  }

  private makeError(message: string): Error {
    return new Error(redact(message, this.token));
  }

  /** Rebuilds any error with a redacted message; HaAuthError is kept as is. */
  private toError(e: unknown): Error {
    if (e instanceof HaAuthError) return e;
    return new Error(this.describe(e));
  }

  private log(level: keyof HaLogger, msg: string): void {
    this.logger[level](redact(msg, this.token));
  }
}
