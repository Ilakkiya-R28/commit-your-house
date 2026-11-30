const BASE_MS = 1000;
const CAP_MS = 30000;
const JITTER = 0.2;

/** Reconnect delay in ms: min(30000, 1000 * 2^attempt) plus up to 20% jitter. */
export function nextDelay(attempt: number, random: () => number = Math.random): number {
  const n = Math.max(0, attempt);
  const base = Math.min(CAP_MS, BASE_MS * 2 ** n);
  return base + base * JITTER * random();
}
