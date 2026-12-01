import type { SimpleGit } from "simple-git";
import type { EntityState } from "../adapters/types.js";
import { parseEntityFile, serializeEntity } from "./serializer.js";
import type { DiffEntry, LogEntry } from "./types.js";

const MAX_LIMIT = 10_000;
const SHA_PATTERN = /^[0-9a-fA-F]{40}$/;
const FIELD_SEP = "\x1f";
const RECORD_SEP = "\x1e";
const CAUSES: ReadonlySet<string> = new Set([
  "user",
  "automation",
  "ghost",
  "mixed",
]);

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Returns true when the repository has at least one commit on HEAD. */
async function hasHead(git: SimpleGit): Promise<boolean> {
  try {
    const out = await git.raw(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    return SHA_PATTERN.test(out.trim());
  } catch {
    return false;
  }
}

async function assertCommit(git: SimpleGit, sha: string): Promise<void> {
  if (typeof sha !== "string" || !SHA_PATTERN.test(sha)) {
    throw new Error(`invalid commit sha: ${String(sha)}`);
  }
  let type = "";
  try {
    type = (await git.raw(["cat-file", "-t", sha])).trim();
  } catch {
    // fall through to the not-found error below
  }
  if (type !== "commit") {
    throw new Error(`commit not found: ${sha}`);
  }
}

function parseMessage(
  raw: string,
  fallbackAt: string,
): { message: string; cause: LogEntry["cause"]; at: string } {
  const text = raw.replace(/\s+$/, "");
  const lines = text.split("\n");
  const message = lines[0] ?? "";
  let cause: LogEntry["cause"] = "automation";
  let at = fallbackAt;
  for (const line of lines.slice(1)) {
    if (line.startsWith("Cause: ")) {
      const c = line.slice("Cause: ".length).trim();
      if (CAUSES.has(c)) cause = c as LogEntry["cause"];
    } else if (line.startsWith("At: ")) {
      at = line.slice("At: ".length).trim();
    }
  }
  return { message, cause, at };
}

/** Newest-first commit log. Rejects with RangeError before any repo access. */
export async function getLog(
  git: SimpleGit,
  limit: number,
): Promise<LogEntry[]> {
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw new RangeError(
      `limit must be an integer from 1 to ${MAX_LIMIT}, got ${String(limit)}`,
    );
  }
  if (!(await hasHead(git))) return [];
  const out = await git.raw([
    "log",
    `--max-count=${limit}`,
    `--format=%H${FIELD_SEP}%cI${FIELD_SEP}%B${RECORD_SEP}`,
  ]);
  const entries: LogEntry[] = [];
  for (const record of out.split(RECORD_SEP)) {
    const trimmed = record.replace(/^\s+/, "");
    if (trimmed === "") continue;
    const [sha, commitDate, body] = trimmed.split(FIELD_SEP);
    if (sha === undefined || body === undefined) continue;
    const fallbackAt = new Date(commitDate ?? "").toISOString();
    entries[entries.length] = { sha, ...parseMessage(body, fallbackAt) };
  }
  return entries;
}

interface TreeFile {
  entityId: string;
  blob: string;
  state: EntityState;
}

async function readTree(git: SimpleGit, sha: string): Promise<TreeFile[]> {
  const listing = await git.raw(["ls-tree", "-r", "-z", sha, "--", "house"]);
  const files: TreeFile[] = [];
  for (const row of listing.split("\0")) {
    if (row === "") continue;
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const [, type, blob] = row.slice(0, tab).split(" ");
    const path = row.slice(tab + 1);
    if (type !== "blob" || blob === undefined || !path.endsWith(".json")) {
      continue;
    }
    const text = await git.raw(["cat-file", "blob", blob]);
    const state = parseEntityFile(text);
    files[files.length] = { entityId: state.entityId, blob, state };
  }
  files.sort((a, b) => compareIds(a.entityId, b.entityId));
  return files;
}

/** Entity states stored in the commit, sorted ascending by entityId. */
export async function readStateAt(
  git: SimpleGit,
  sha: string,
): Promise<EntityState[]> {
  await assertCommit(git, sha);
  return (await readTree(git, sha)).map((f) => f.state);
}

/** Added, removed and changed entities between two commits. */
export async function diffStates(
  git: SimpleGit,
  shaA: string,
  shaB: string,
): Promise<DiffEntry[]> {
  await assertCommit(git, shaA);
  await assertCommit(git, shaB);
  const [a, b] = await Promise.all([readTree(git, shaA), readTree(git, shaB)]);
  const mapA = new Map(a.map((f) => [f.entityId, f]));
  const mapB = new Map(b.map((f) => [f.entityId, f]));
  const ids = [...new Set([...mapA.keys(), ...mapB.keys()])].sort(compareIds);
  const out: DiffEntry[] = [];
  for (const entityId of ids) {
    const before = mapA.get(entityId);
    const after = mapB.get(entityId);
    if (before && after) {
      if (
        before.blob === after.blob ||
        serializeEntity(before.state, [], "") ===
          serializeEntity(after.state, [], "")
      ) {
        continue;
      }
    }
    out[out.length] = {
      entityId,
      before: before?.state ?? null,
      after: after?.state ?? null,
    };
  }
  return out;
}
