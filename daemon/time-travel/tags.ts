/** Tag naming helpers for time-travel. */

export const SCENE_NAME_PATTERN: RegExp = /^[a-z0-9-]{1,64}$/;

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

/** `rewind-<first 7 of sha>-<UTC YYYYMMDDTHHmmssSSSZ>` */
export function rewindTagBase(targetSha: string, now: Date): string {
  const stamp =
    pad(now.getUTCFullYear(), 4) +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2) +
    "T" +
    pad(now.getUTCHours(), 2) +
    pad(now.getUTCMinutes(), 2) +
    pad(now.getUTCSeconds(), 2) +
    pad(now.getUTCMilliseconds(), 3) +
    "Z";
  return `rewind-${targetSha.slice(0, 7)}-${stamp}`;
}

/** `scene/<name>` */
export function sceneTagName(name: string): string {
  return `scene/${name}`;
}

/** Returns `base` if unused, else the smallest unused `base-N` with N >= 2. */
export async function uniqueTagName(
  base: string,
  exists: (candidate: string) => Promise<boolean>,
): Promise<string> {
  if (!(await exists(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!(await exists(candidate))) return candidate;
  }
}
