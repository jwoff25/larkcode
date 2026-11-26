import { execFile } from "node:child_process";
import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { simpleGit } from "simple-git";

const execFileAsync = promisify(execFile);

export const CHECKPOINT_REF_PREFIX = "refs/stepwise/checkpoints/";

const FALLBACK_IDENTITY = { name: "Stepwise", email: "stepwise@localhost" };

export interface Checkpoint {
  sha: string;
  ref: string;
}

/**
 * Thin wrapper over the system git. Checkpoints are snapshot commits stored under `refs/stepwise/`,
 * built with a throwaway index, so they never move the user's HEAD, branch, or staging area.
 */
export class GitHelper {
  constructor(readonly cwd: string) {}

  private git() {
    return simpleGit({ baseDir: this.cwd });
  }

  async isRepo(): Promise<boolean> {
    try {
      return (await this.git().raw(["rev-parse", "--is-inside-work-tree"])).trim() === "true";
    } catch {
      return false;
    }
  }

  async init(): Promise<void> {
    await this.git().init();
  }

  /** The commit HEAD points at, or null in a repository with no commits yet. */
  async headSha(): Promise<string | null> {
    try {
      return (await this.git().raw(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim() || null;
    } catch {
      return null;
    }
  }

  async resolveRef(ref: string): Promise<string | null> {
    try {
      return (await this.git().raw(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Snapshot the whole working tree (respecting .gitignore) as a commit whose parent is HEAD, and point
   * `refs/stepwise/checkpoints/<label>` at it.
   */
  async checkpoint(label: string, message: string): Promise<Checkpoint> {
    const plain = this.git();
    const top = (await plain.raw(["rev-parse", "--show-toplevel"])).trim();
    const gitDir = (await plain.raw(["rev-parse", "--absolute-git-dir"])).trim();
    const tmpIndex = join(gitDir, `stepwise-index-${process.pid}-${Date.now()}`);
    try {
      // Start from the real index so unchanged files don't need re-hashing.
      await copyFile(join(gitDir, "index"), tmpIndex).catch(() => undefined);
      const env = { ...process.env, ...(await this.identityEnv()), GIT_INDEX_FILE: tmpIndex };
      const g = (args: string[]) => runGit(top, args, env);
      await g(["add", "--all", "--", "."]);
      const tree = (await g(["write-tree"])).trim();
      const parent = await this.headSha();
      const args = ["commit-tree", tree, "-m", message];
      if (parent) args.push("-p", parent);
      const sha = (await g(args)).trim();
      const ref = `${CHECKPOINT_REF_PREFIX}${label}`;
      await g(["update-ref", ref, sha]);
      return { sha, ref };
    } finally {
      await rm(tmpIndex, { force: true });
    }
  }

  /** Use the user's git identity when they have one; otherwise commit as Stepwise rather than fail. */
  private async identityEnv(): Promise<Record<string, string>> {
    const get = async (key: string) => {
      try {
        return (await this.git().raw(["config", "--get", key])).trim();
      } catch {
        return "";
      }
    };
    const env: Record<string, string> = {};
    if (!process.env.GIT_AUTHOR_NAME && !process.env.GIT_COMMITTER_NAME && !(await get("user.name"))) {
      env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = FALLBACK_IDENTITY.name;
    }
    if (!process.env.GIT_AUTHOR_EMAIL && !process.env.GIT_COMMITTER_EMAIL && !(await get("user.email"))) {
      env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = FALLBACK_IDENTITY.email;
    }
    return env;
  }
}

/**
 * Checkpoints need a private GIT_INDEX_FILE, which simple-git's environment guard refuses whenever the
 * ambient environment also carries guarded variables such as GIT_EDITOR. These plumbing calls go to git directly.
 */
async function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, env, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}
