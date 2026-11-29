import { execFile } from "node:child_process";
import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { CHECKPOINT_REF_PREFIX } from "@stepwise/schema";
import { hasErrorCode, StepwiseError } from "./errors.js";

/** How long a single git command may run before it is killed. */
export const DEFAULT_GIT_TIMEOUT_MS = 60_000;

/** Commits made for users with no git identity are attributed to the product, not to a made-up person. */
const FALLBACK_IDENTITY = { name: "LarkCode", email: "larkcode@localhost" };

/** Labels become the last component of a ref name, so keep them to characters git accepts everywhere. */
const CHECKPOINT_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** A snapshot commit and the ref that points at it. */
export interface Checkpoint {
  readonly sha: string;
  readonly ref: string;
}

/** Options shared by every git call a `GitHelper` makes. */
export interface GitHelperOptions {
  /** Cancels any running git command. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

type GitResult = { exitCode: number; stdout: string; stderr: string };

/**
 * Thin wrapper over the system git. Checkpoints are snapshot commits stored under `refs/stepwise/`,
 * built with a throwaway index, so they never move the user's HEAD, branch, or staging area.
 */
export class GitHelper {
  constructor(
    readonly cwd: string,
    private readonly options: GitHelperOptions = {},
  ) {}

  /** True inside a git work tree; false in a folder that isn't part of a repository. */
  async isRepo(): Promise<boolean> {
    const result = await this.tryGit(["rev-parse", "--is-inside-work-tree"]);
    if (result.exitCode === 0) return result.stdout.trim() === "true";
    if (/not a git repository/i.test(result.stderr)) return false;
    throw gitFailure(["rev-parse", "--is-inside-work-tree"], result);
  }

  /** Runs `git init` in `cwd`. */
  async init(): Promise<void> {
    await this.git(["init", "--quiet"]);
  }

  /** The commit HEAD points at, or undefined in a repository with no commits yet. */
  headSha(): Promise<string | undefined> {
    return this.resolveRef("HEAD");
  }

  /** The commit a ref points at, or undefined when the ref doesn't exist. */
  async resolveRef(ref: string): Promise<string | undefined> {
    const args = ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`];
    const result = await this.tryGit(args);
    if (result.exitCode === 0) return result.stdout.trim();
    // --verify --quiet exits 1 with no output when the ref is missing; anything else is a real failure.
    if (result.exitCode === 1) return undefined;
    throw gitFailure(args, result);
  }

  /**
   * Snapshot the whole working tree (respecting .gitignore) as a commit whose parent is HEAD, and point
   * `refs/stepwise/checkpoints/<label>` at it. Throws if `label` isn't a plain ref component.
   */
  async checkpoint(label: string, message: string): Promise<Checkpoint> {
    if (!CHECKPOINT_LABEL_PATTERN.test(label)) throw new Error(`Invalid checkpoint label: ${JSON.stringify(label)}`);
    const [top, gitDir, parent, identity] = await Promise.all([
      this.git(["rev-parse", "--show-toplevel"]),
      this.git(["rev-parse", "--absolute-git-dir"]),
      this.headSha(),
      this.identityEnv(),
    ]);
    const tmpIndex = join(gitDir, `stepwise-index-${process.pid}-${Date.now()}`);
    try {
      await copyRealIndex(join(gitDir, "index"), tmpIndex);
      const env = { ...identity, GIT_INDEX_FILE: tmpIndex };
      const g = (args: string[]) => this.git(args, { cwd: top, env });
      await g(["add", "--all", "--", "."]);
      const tree = await g(["write-tree"]);
      // Checkpoints are private refs; signing them would only add a pinentry prompt.
      const commitArgs = ["commit-tree", "--no-gpg-sign", tree, "-m", message];
      if (parent) commitArgs.push("-p", parent);
      const sha = await g(commitArgs);
      const ref = `${CHECKPOINT_REF_PREFIX}${label}`;
      await g(["update-ref", ref, sha]);
      return { sha, ref };
    } finally {
      await rm(tmpIndex, { force: true });
    }
  }

  /** Use the user's git identity when they have one; otherwise commit as LarkCode rather than fail. */
  private async identityEnv(): Promise<Record<string, string>> {
    const [name, email] = await Promise.all([this.configValue("user.name"), this.configValue("user.email")]);
    const env: Record<string, string> = {};
    if (!process.env.GIT_AUTHOR_NAME && !process.env.GIT_COMMITTER_NAME && !name) {
      env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = FALLBACK_IDENTITY.name;
    }
    if (!process.env.GIT_AUTHOR_EMAIL && !process.env.GIT_COMMITTER_EMAIL && !email) {
      env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = FALLBACK_IDENTITY.email;
    }
    return env;
  }

  private async configValue(key: string): Promise<string | undefined> {
    const args = ["config", "--get", key];
    const result = await this.tryGit(args);
    if (result.exitCode === 0) return result.stdout.trim() || undefined;
    if (result.exitCode === 1) return undefined; // key not set
    throw gitFailure(args, result);
  }

  /** Runs git and returns trimmed stdout, throwing on a non-zero exit. */
  private async git(args: string[], extra: { cwd?: string; env?: Record<string, string> } = {}): Promise<string> {
    const result = await this.tryGit(args, extra);
    if (result.exitCode !== 0) throw gitFailure(args, result);
    return result.stdout.trim();
  }

  /** Runs git and reports its exit code instead of throwing on failure. */
  private tryGit(args: string[], extra: { cwd?: string; env?: Record<string, string> } = {}): Promise<GitResult> {
    return runGit(args, {
      cwd: extra.cwd ?? this.cwd,
      env: { ...process.env, ...extra.env },
      signal: this.options.signal,
      timeoutMs: this.options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    });
  }
}

/** Start from the real index so unchanged files don't need re-hashing. A fresh repo has no index yet. */
async function copyRealIndex(from: string, to: string): Promise<void> {
  try {
    await copyFile(from, to);
  } catch (err) {
    if (!hasErrorCode(err, "ENOENT")) throw err;
  }
}

function gitFailure(args: string[], result: GitResult): StepwiseError {
  const detail = result.stderr.trim() || result.stdout.trim() || "no output";
  return new StepwiseError(`git ${args[0]} failed (exit ${result.exitCode}): ${detail}`);
}

/**
 * Spawns git with an argument array (no shell). Resolves with the exit code for normal failures and rejects
 * only when git couldn't run, timed out, or was aborted.
 */
function runGit(
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal | undefined; timeoutMs: number },
): Promise<GitResult> {
  const { cwd, env, signal, timeoutMs } = options;
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, env, signal, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve({ exitCode: 0, stdout, stderr });
        if (typeof err.code === "number") return resolve({ exitCode: err.code, stdout, stderr });
        if (hasErrorCode(err, "ENOENT")) {
          const message = `Could not run git in ${cwd}. Check that git is installed and on PATH, and that the folder exists.`;
          return reject(new StepwiseError(message, { cause: err }));
        }
        if (err.killed && !signal?.aborted) {
          return reject(new StepwiseError(`git ${args[0]} timed out after ${timeoutMs} ms`, { cause: err }));
        }
        reject(err);
      },
    );
  });
}
