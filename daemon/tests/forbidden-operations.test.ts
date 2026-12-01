import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Requirements 6.1, 6.6, 7.7: the commit engine must never use history-rewriting
// or remote-publishing git operations.
const FORBIDDEN = /--force-with-lease|--force|--amend|reset|rebase|push/gi;

const engineDir = join(dirname(fileURLToPath(import.meta.url)), "..", "commit-engine");

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listTs(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("forbidden git operations scan", () => {
  it("finds no forbidden operations in daemon/commit-engine sources", () => {
    const files = listTs(engineDir);
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        for (const m of line.matchAll(FORBIDDEN)) {
          hits.push(`${relative(engineDir, file)}:${i + 1} matched "${m[0]}"`);
        }
      });
    }
    expect(hits, `Forbidden operations found:\n${hits.join("\n")}`).toEqual([]);
  });
});
