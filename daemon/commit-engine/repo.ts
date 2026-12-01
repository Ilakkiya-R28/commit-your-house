import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";

export const COMMIT_IDENTITY_NAME = "Commit Your House";
export const COMMIT_IDENTITY_EMAIL = "house@localhost";

export interface CommitBatchOptions {
  /** Create the commit even when nothing is staged (initial snapshot only). */
  allowEmpty?: boolean;
}

/** Variables simple-git refuses to pass through (editors, pagers, askpass helpers). */
const UNSAFE_ENV = new Set(["EDITOR", "PAGER", "PREFIX", "SSH_ASKPASS"]);

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Wraps the Runtime_Repo. Only add / commit style write operations are used.
 * Read-style methods (log, readTreeAt, diff) live in read-api.ts and use `git`.
 */
export class RuntimeRepo {
  readonly repoPath: string;

  constructor(repoPath: string) {
    this.repoPath = repoPath;
  }

  /**
   * simple-git handle bound to the repo path, for read-api.ts. simple-git needs
   * the directory to exist, so call this only after ensureInitialized().
   */
  get git(): SimpleGit {
    return simpleGit({ baseDir: this.repoPath });
  }

  private identityEnv(authorDate?: string): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      // Inherited GIT_* variables are dropped: simple-git rejects some, and they could override identity.
      const key = k.toUpperCase();
      if (v !== undefined && !key.startsWith("GIT_") && !UNSAFE_ENV.has(key)) env[k] = v;
    }
    env.GIT_AUTHOR_NAME = COMMIT_IDENTITY_NAME;
    env.GIT_AUTHOR_EMAIL = COMMIT_IDENTITY_EMAIL;
    env.GIT_COMMITTER_NAME = COMMIT_IDENTITY_NAME;
    env.GIT_COMMITTER_EMAIL = COMMIT_IDENTITY_EMAIL;
    if (authorDate) {
      env.GIT_AUTHOR_DATE = authorDate;
      env.GIT_COMMITTER_DATE = authorDate;
    }
    return env;
  }

  /**
   * Creates DATA_DIR and the repo directory if missing, runs `git init` when the
   * repo does not exist yet, and sets a local identity. Existing repos are reused
   * untouched. Errors name the failed step.
   */
  async ensureInitialized(): Promise<{ created: boolean }> {
    try {
      await mkdir(dirname(this.repoPath), { recursive: true });
      await mkdir(this.repoPath, { recursive: true });
    } catch (err) {
      throw new Error(`create DATA_DIR: ${describe(err)}`);
    }

    let exists = false;
    try {
      exists = (await stat(join(this.repoPath, ".git"))).isDirectory();
    } catch {
      exists = false;
    }
    if (exists) return { created: false };

    try {
      await this.git.init();
      await this.git.addConfig("user.name", COMMIT_IDENTITY_NAME, false, "local");
      await this.git.addConfig("user.email", COMMIT_IDENTITY_EMAIL, false, "local");
      await this.git.addConfig("core.autocrlf", "false", false, "local");
    } catch (err) {
      throw new Error(`git init: ${describe(err)}`);
    }
    return { created: true };
  }

  async hasCommits(): Promise<boolean> {
    try {
      const out = await this.git.raw(["rev-parse", "--verify", "HEAD"]);
      return /^[0-9a-f]{40,64}$/i.test(out.trim());
    } catch {
      return false;
    }
  }

  /**
   * Stages `house/` and commits. Returns the new sha, or null when nothing was
   * staged (and allowEmpty is not set). Failures when allowEmpty is set are
   * reported as `initial snapshot`.
   */
  async commitBatch(
    subject: string,
    trailerBody: string,
    authorDate?: string,
    options: CommitBatchOptions = {},
  ): Promise<string | null> {
    const allowEmpty = options.allowEmpty === true;
    try {
      // `-A` also stages deletions; the pathspec limits it to house/.
      // `house/` may not exist yet (e.g. empty initial snapshot); the pathspec would fail.
      const houseExists = await stat(join(this.repoPath, "house")).then(
        (s) => s.isDirectory(),
        () => false,
      );
      if (houseExists) await this.git.raw(["add", "-A", "--", "house"]);

      if (!allowEmpty) {
        const staged = await this.git.raw(["diff", "--cached", "--name-only"]);
        if (staged.trim() === "") return null;
      }

      const message = trailerBody ? `${subject}\n\n${trailerBody}` : subject;
      const args = [
        "-c", `user.name=${COMMIT_IDENTITY_NAME}`,
        "-c", `user.email=${COMMIT_IDENTITY_EMAIL}`,
        "-c", "commit.gpgsign=false",
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        `--author=${COMMIT_IDENTITY_NAME} <${COMMIT_IDENTITY_EMAIL}>`,
      ];
      args.splice(args.length, 0, ...(allowEmpty ? ["--allow-empty"] : []), "-m", message);

      await simpleGit({ baseDir: this.repoPath }).env(this.identityEnv(authorDate)).raw(args);
      return (await this.git.raw(["rev-parse", "HEAD"])).trim();
    } catch (err) {
      if (allowEmpty) throw new Error(`initial snapshot: ${describe(err)}`);
      throw err;
    }
  }
}
