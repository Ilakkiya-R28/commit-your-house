import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Batcher } from "../commit-engine/batcher.js";
import { CommitQueue } from "../commit-engine/queue.js";
import type { StateChange } from "../adapters/types.js";
import type { Batch } from "../commit-engine/types.js";

function change(entityId: string, state: string): StateChange {
  return {
    entityId,
    oldState: null,
    newState: { entityId, state, attributes: {} },
    cause: "user",
    at: "2024-01-01T00:00:00.000Z",
  };
}

describe("Batcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits nothing before the window elapses, then one batch in arrival order", () => {
    const batches: Batch[] = [];
    const b = new Batcher(500, (x) => batches.push(x));
    const a = change("light.a", "on");
    const c = change("light.b", "off");
    b.add(a);
    vi.advanceTimersByTime(499);
    expect(batches).toEqual([]);
    b.add(c);
    vi.advanceTimersByTime(1);
    expect(batches).toEqual([{ changes: [a, c] }]);
  });

  it("does not restart the timer on later pushes", () => {
    const batches: Batch[] = [];
    const b = new Batcher(500, (x) => batches.push(x));
    b.add(change("light.a", "on"));
    vi.advanceTimersByTime(400);
    b.add(change("light.b", "on"));
    vi.advanceTimersByTime(100); // t=500 from first push
    expect(batches).toHaveLength(1);
    expect(batches[0].changes.map((c) => c.entityId)).toEqual([
      "light.a",
      "light.b",
    ]);
  });

  it("emits exactly one batch per window and opens a new window on next push", () => {
    const batches: Batch[] = [];
    const b = new Batcher(100, (x) => batches.push(x));
    b.add(change("light.a", "on"));
    vi.advanceTimersByTime(1000);
    expect(batches).toHaveLength(1);
    b.add(change("light.b", "on"));
    vi.advanceTimersByTime(99);
    expect(batches).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(batches).toHaveLength(2);
    expect(batches[1].changes.map((c) => c.entityId)).toEqual(["light.b"]);
  });

  it("flush closes the open batch immediately and the timer does not re-emit", () => {
    const batches: Batch[] = [];
    const b = new Batcher(500, (x) => batches.push(x));
    const a = change("light.a", "on");
    b.add(a);
    b.flush();
    expect(batches).toEqual([{ changes: [a] }]);
    vi.advanceTimersByTime(5000);
    expect(batches).toHaveLength(1);
  });

  it("flush with nothing pending emits nothing", () => {
    const batches: Batch[] = [];
    const b = new Batcher(500, (x) => batches.push(x));
    b.flush();
    vi.advanceTimersByTime(1000);
    expect(batches).toEqual([]);
  });
});

describe("CommitQueue", () => {
  it("runs tasks in FIFO order, one at a time", async () => {
    const q = new CommitQueue();
    const log: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const mk = (name: string, delay: number) => async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, delay));
      log.push(name);
      running--;
      return name;
    };
    const results = await Promise.all([
      q.enqueue(mk("a", 20)),
      q.enqueue(mk("b", 1)),
      q.enqueue(mk("c", 5)),
    ]);
    expect(results).toEqual(["a", "b", "c"]);
    expect(log).toEqual(["a", "b", "c"]);
    expect(maxRunning).toBe(1);
  });

  it("surfaces a rejection to its caller without blocking later tasks", async () => {
    const q = new CommitQueue();
    const p1 = q.enqueue(async () => {
      throw new Error("boom");
    });
    const p2 = q.enqueue(async () => "ok");
    await expect(p1).rejects.toThrow("boom");
    await expect(p2).resolves.toBe("ok");
    await expect(q.enqueue(async () => 3)).resolves.toBe(3);
  });

  it("drain waits for in-flight and queued work", async () => {
    const q = new CommitQueue();
    const done: string[] = [];
    void q.enqueue(async () => {
      await new Promise((r) => setTimeout(r, 20));
      done.push("a");
    });
    void q.enqueue(async () => {
      await new Promise((r) => setTimeout(r, 10));
      done.push("b");
    });
    await q.drain();
    expect(done).toEqual(["a", "b"]);
  });

  it("drain resolves even when a task rejected, and on an empty queue", async () => {
    const q = new CommitQueue();
    await expect(q.drain()).resolves.toBeUndefined();
    const p = q.enqueue(async () => {
      throw new Error("x");
    });
    p.catch(() => undefined);
    await expect(q.drain()).resolves.toBeUndefined();
  });

  it("drain includes tasks enqueued while draining", async () => {
    const q = new CommitQueue();
    const done: string[] = [];
    void q.enqueue(async () => {
      void q.enqueue(async () => {
        await new Promise((r) => setTimeout(r, 5));
        done.push("inner");
      });
      done.push("outer");
    });
    await q.drain();
    expect(done).toEqual(["outer", "inner"]);
  });
});
