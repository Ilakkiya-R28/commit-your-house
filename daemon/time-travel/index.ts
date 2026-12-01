import type { SimpleGit } from "simple-git";
import type { DeviceAdapter } from "../adapters/types.js";
import type { CommitEngine } from "../commit-engine/types.js";
import { createSafetyPolicy } from "../safety/index.js";
import { buildPlan } from "./plan.js";
import { SCENE_NAME_PATTERN, sceneTagName } from "./tags.js";
import type {
  RewindPlan,
  RewindResult,
  Scene,
  TimeTravelOptions,
} from "./types.js";

export type {
  ActionResult,
  PlanAction,
  PlanStatus,
  RewindPlan,
  RewindResult,
  Scene,
  TimeTravelOptions,
} from "./types.js";

export interface TimeTravel {
  planRewind(targetSha: string): Promise<RewindPlan>;
  applyRewind(plan: RewindPlan, approvals: string[]): Promise<RewindResult>;
  saveScene(name: string, sha: string): Promise<void>;
  listScenes(): Promise<Scene[]>;
  planScene(name: string): Promise<RewindPlan>;
}

const SCENE_PREFIX = "scene/";

export function createTimeTravel(
  _adapter: DeviceAdapter,
  commitEngine: CommitEngine,
  git: SimpleGit,
  options?: TimeTravelOptions,
): TimeTravel {
  const safety = createSafetyPolicy(options);

  /** Throws an error naming the sha when it is malformed or not a commit. */
  async function assertSha(sha: string): Promise<void> {
    await commitEngine.diffStates(sha, sha);
  }

  async function tagExists(tag: string): Promise<boolean> {
    const out = await git.raw(["tag", "--list", tag]);
    return out.split("\n").some((l) => l.trim() === tag);
  }

  async function planRewind(targetSha: string): Promise<RewindPlan> {
    await assertSha(targetSha);
    const head = (await commitEngine.getLog(1))[0];
    if (head === undefined) {
      throw new Error("cannot plan a rewind: the repository has no commits");
    }
    const headSha = head.sha;
    const entries =
      targetSha === headSha
        ? []
        : await commitEngine.diffStates(targetSha, headSha);
    return {
      targetSha,
      headSha,
      actions: buildPlan(entries, safety),
      __brand: "RewindPlan",
    };
  }

  async function saveScene(name: string, sha: string): Promise<void> {
    if (typeof name !== "string" || !SCENE_NAME_PATTERN.test(name)) {
      throw new Error(`invalid scene name: ${String(name)}`);
    }
    await assertSha(sha);
    if (await tagExists(sceneTagName(name))) {
      throw new Error(`scene already exists: ${name}`);
    }
    await git.raw(["tag", sceneTagName(name), sha]);
  }

  async function listScenes(): Promise<Scene[]> {
    const out = await git.raw(["tag", "--list", `${SCENE_PREFIX}*`]);
    const tags = out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith(SCENE_PREFIX));
    const scenes: Scene[] = [];
    for (const tag of tags) {
      const info = await git.raw([
        "log",
        "-1",
        "--format=%H%x1f%cI",
        `refs/tags/${tag}`,
      ]);
      const [sha, date] = info.trim().split("\x1f");
      if (sha === undefined || date === undefined) continue;
      scenes[scenes.length] = {
        name: tag.slice(SCENE_PREFIX.length),
        sha,
        date: new Date(date).toISOString(),
      };
    }
    scenes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return scenes;
  }

  async function planScene(name: string): Promise<RewindPlan> {
    let sha = "";
    if (typeof name === "string" && SCENE_NAME_PATTERN.test(name)) {
      try {
        sha = (
          await git.raw([
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/tags/${sceneTagName(name)}^{commit}`,
          ])
        ).trim();
      } catch {
        sha = "";
      }
    }
    if (sha === "") {
      throw new Error(`scene not found: ${String(name)}`);
    }
    return planRewind(sha);
  }

  async function applyRewind(): Promise<RewindResult> {
    throw new Error("applyRewind is not implemented yet");
  }

  return { planRewind, applyRewind, saveScene, listScenes, planScene };
}
