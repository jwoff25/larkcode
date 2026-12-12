import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Checks, Command, Config } from "@larkcode/schema";
import crossSpawn from "cross-spawn";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";

/** Time limit for one check command when the config doesn't set `checks.timeoutMs`. */
export const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60_000;

/** How much of a command's output is kept: the end, where the error usually is. */
export const MAX_CHECK_OUTPUT_CHARS = 8_000;

/** Environment variables whose names look like credentials. Check commands run model-written code. */
const SECRET_NAME_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|COOKIE/i;

/** A check command, in the order they run. */
export type CheckStep = "setup" | "build" | "test";

/** How a command ended. `exitCode` is null when it was killed (timed out or aborted). */
export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  /** Interleaved stdout and stderr, cut to the last `MAX_CHECK_OUTPUT_CHARS` characters. */
  output: string;
}

/** Options for `runCommand`. */
export interface RunCommandOptions {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * Runs a project command and reports how it ended. A failing or timed-out command is a normal result, since that is
 * what checks are for. No shell is involved on macOS and Linux; on Windows, `cross-spawn` finds the program through
 * PATHEXT and runs `.cmd` shims such as `npm` with each argument escaped, which plain `spawn` refuses to do.
 * @throws LarkCodeError when the program can't be started at all, which is a config problem rather than a failure.
 */
export function runCommand(command: Command, options: RunCommandOptions): Promise<CommandResult> {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("runCommand needs a program to run");
  return new Promise((resolve, reject) => {
    let output = "";
    const append = (data: Buffer) => {
      output = (output + data.toString("utf8")).slice(-MAX_CHECK_OUTPUT_CHARS);
    };
    let child: ChildProcess;
    try {
      child = crossSpawn(program, args, {
        cwd: options.cwd,
        env: definedEntries(options.env),
        signal: options.signal,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      // spawn throws synchronously for some bad programs (EINVAL, for example).
      reject(cannotStart(program, err));
      return;
    }
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    // Our own timer rather than spawn's `timeout` option: Node never clears that one when the program fails to
    // start, so it kept the process alive for the whole timeout after the error was reported.
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeoutMs);
    let hasFailedToStart = false;
    child.on("error", (err) => {
      clearTimeout(timer);
      // Aborts are the caller's to handle; timeouts surface through "close" with a null code.
      if (options.signal?.aborted) return reject(err);
      // On Windows, cross-spawn runs a program it can't find through cmd.exe, which starts (so there is a pid) and
      // exits 1; cross-spawn then reports ENOENT in place of the exit. Either way the program never ran.
      if (child.pid === undefined || hasErrorCode(err, "ENOENT")) {
        hasFailedToStart = true;
        reject(cannotStart(program, err));
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (options.signal?.aborted || hasFailedToStart) return;
      resolve({ exitCode: code, timedOut: code === null, output });
    });
  });
}

function cannotStart(program: string, cause: unknown): LarkCodeError {
  const reason = hasErrorCode(cause, "ENOENT")
    ? "it was not found"
    : cause instanceof Error
      ? cause.message
      : String(cause);
  return new LarkCodeError(
    `Could not run "${program}" (${reason}). Check that it is installed and on PATH, or change "checks" in ` +
      ".harness/config.json.",
    { cause },
  );
}

/** Whether a variable's name looks like it holds a credential, so check commands never see it (see `scrubEnv`). */
export function isSecretEnvName(name: string): boolean {
  return SECRET_NAME_PATTERN.test(name);
}

/**
 * A copy of `env` without anything that looks like a credential, plus the extra `secretNames` (such as each
 * model's `apiKeyEnv`). Check commands run code a model wrote, so they must not see the user's API keys.
 */
export function scrubEnv(
  env: Readonly<Record<string, string | undefined>>,
  secretNames: readonly string[] = [],
): Record<string, string> {
  const extra = new Set(secretNames);
  return Object.fromEntries(
    Object.entries(definedEntries(env)).filter(([name]) => !isSecretEnvName(name) && !extra.has(name)),
  );
}

/** The variables that hold this config's API keys, so check commands never see them (see `scrubEnv`). */
export function apiKeyEnvNames(config: Config): string[] {
  return Object.values(config.models).flatMap((ref) => (ref?.apiKeyEnv ? [ref.apiKeyEnv] : []));
}

/** The result of running some check steps on one commit. Steps without a configured command are skipped. */
export type CheckOutcome =
  | { ok: true; passed: CheckStep[]; skipped: CheckStep[] }
  | { ok: false; step: CheckStep; command: Command; result: CommandResult };

/**
 * Remembers how checks ended, so a step that is run again after being interrupted doesn't rerun checks it had
 * finished. `key` names exactly what ran: the files, the steps and their commands.
 */
export interface CheckCache {
  /** The saved outcome for `key`, or `run()`'s, which is saved unless the run was aborted. */
  remember(key: string, run: () => Promise<CheckOutcome>): Promise<CheckOutcome>;
}

/** Options for `CheckWorktree`. */
export interface CheckWorktreeOptions {
  checks: Checks | undefined;
  /** Where finished check runs are remembered (see `CheckCache`). */
  cache?: CheckCache;
  /** The environment commands run with; scrub it with `scrubEnv` first. */
  env: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}

/**
 * A temporary linked worktree of the project where check commands run against answer-key commits, so the user's
 * working tree is never touched. Created on first use; always call `dispose()` (in a `finally`).
 */
export class CheckWorktree {
  private dir: string | undefined;
  private projectDir: string | undefined;

  constructor(
    private readonly git: GitHelper,
    private readonly options: CheckWorktreeOptions,
  ) {}

  /** Whether the config has a command for `step`. */
  hasCommand(step: CheckStep): boolean {
    return this.options.checks?.[step] !== undefined;
  }

  /** Checks out `sha` in the worktree and runs `steps` in order, stopping at the first failure. */
  async run(sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> {
    const { cache, checks } = this.options;
    if (!cache) return this.runUncached(sha, steps);
    // The tree, not the commit: a commit made again from the same files has a new date, so a new sha.
    const key = JSON.stringify({ tree: await this.git.treeOf(sha), steps, checks: checks ?? null });
    return cache.remember(key, () => this.runUncached(sha, steps));
  }

  private async runUncached(sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> {
    const dir = await this.checkout(sha);
    const passed: CheckStep[] = [];
    const skipped: CheckStep[] = [];
    for (const step of steps) {
      const command = this.options.checks?.[step];
      if (!command) {
        skipped.push(step);
        continue;
      }
      const result = await runCommand(command, {
        cwd: dir,
        env: this.options.env,
        timeoutMs: this.options.checks?.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
        signal: this.options.signal,
      });
      if (result.exitCode !== 0) return { ok: false, step, command, result };
      passed.push(step);
    }
    return { ok: true, passed, skipped };
  }

  /** Removes the worktree and its folder. Safe to call more than once, or when it was never created. */
  async dispose(): Promise<void> {
    const dir = this.dir;
    if (dir === undefined) return;
    this.dir = undefined;
    this.projectDir = undefined;
    try {
      // Without the session's signal: after Ctrl-C the cleanup must still run, or git keeps a stale worktree entry.
      await new GitHelper(this.git.cwd).removeWorktree(dir);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  private async checkout(sha: string): Promise<string> {
    if (this.dir !== undefined && this.projectDir !== undefined) {
      await new GitHelper(this.dir, { signal: this.options.signal }).checkoutClean(sha);
      return this.projectDir;
    }
    const dir = await mkdtemp(join(tmpdir(), "larkcode-check-"));
    this.dir = dir;
    await this.git.addWorktree(dir, sha);
    // Run commands from the project's folder, which may sit below the repository's top.
    this.projectDir = join(dir, ...(await this.git.prefix()).split("/").filter((part) => part !== ""));
    return this.projectDir;
  }
}

/** Describes a failed check for the user and, as retry feedback, for the model. */
export function describeFailure(outcome: Extract<CheckOutcome, { ok: false }>): string {
  const how = outcome.result.timedOut ? "timed out" : `exited with code ${outcome.result.exitCode}`;
  const output = outcome.result.output.trim() || "(no output)";
  return `The ${outcome.step} command \`${outcome.command.join(" ")}\` ${how}. Output (last part):\n${output}`;
}

function definedEntries(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}
