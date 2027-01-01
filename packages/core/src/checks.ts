import type { ChildProcess } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Checks, type Command, type Config, isTestFile } from "@larkcode/schema";
import { formatDuration, narrate, reportActivity, trackActivity, uniqueActivityKey } from "./activity.js";
import { fillEnvValues, isEnvFile, readUserFile } from "./env-files.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { lockUpdatingInstall } from "./frozen-install.js";
import { isLockfile } from "./generated-files.js";
import { type FileContent, GitHelper } from "./git.js";
import { couldNotRunHere, namedChecks } from "./named-checks.js";
import { startCommand, stopLeftovers, stopProcesses } from "./process-group.js";
import { eitherSignal } from "./review-limit.js";
import { sandboxed } from "./write-sandbox.js";

/** Time limit for one check command when the config doesn't set `checks.timeoutMs`. */
export const DEFAULT_CHECK_TIMEOUT_MS = 10 * 60_000;

/** How much of a command's output is kept: the end, where the error usually is. */
export const MAX_CHECK_OUTPUT_CHARS = 8_000;

/**
 * How much of the start of a long output is kept besides its end: tools often print the cause first (the file that
 * failed, the package that crashed) and then a long trace that the end alone shows.
 */
export const MAX_CHECK_OUTPUT_HEAD_CHARS = 3_000;

/**
 * How many failure lines (see `FAILURE_LINE_PATTERN`) are kept from a command's whole output. A monorepo's test run
 * ends with a long summary, so the failing test's name is often far above the kept end.
 */
export const MAX_FAILURE_LINES = 60;

/**
 * Lines that name what failed, in the output of common build tools and test runners: vitest and jest (`FAIL`, `×`),
 * TypeScript and most compilers (`error TS2304:`, `error[E0308]:`, `error:`), Rust panics, thrown errors and assertions, Go (`--- FAIL`) and pytest
 * (`FAILED`, `E   `).
 */
const FAILURE_LINE_PATTERN =
  /\bFAIL(?:ED)?\b|^\s*(?:\S+:\s+)?[×✗✖]\s|\berror(?: [A-Z]+\d+|\[E\d+\])?:|\bpanicked at |\b\w*Error:|Test timed out|^E\s{2,}\S/;

/**
 * What every command in a check worktree runs with. Python takes a compiled file for up to date when the source has the
 * same size and was written in the same second, which two versions checked out one after the other often are.
 */
const CHECK_ENV: Readonly<Record<string, string>> = { PYTHONDONTWRITEBYTECODE: "1" };

/** Terminal colour and cursor codes, which some tools print even into a pipe. */
export const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/** Environment variables whose names look like credentials. Check commands run model-written code. */
const SECRET_NAME_PATTERN = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|COOKIE/i;

/**
 * Files that say which dependencies a project installs. When one changes (or a project is first checked out), the
 * setup command must run again before a build means anything.
 */
const DEPENDENCY_MANIFESTS = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "requirements.txt",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "Pipfile",
  "Pipfile.lock",
  "setup.py",
  "setup.cfg",
  "Cargo.toml",
  "Cargo.lock",
  "go.mod",
  "go.sum",
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "Package.swift",
  "pubspec.yaml",
  "pubspec.lock",
  "mix.exs",
  "mix.lock",
  "deno.json",
  "deno.jsonc",
  "deno.lock",
  "Podfile",
  "build.sbt",
  "libs.versions.toml",
  "Directory.Packages.props",
  "packages.lock.json",
  "vcpkg.json",
  "conanfile.txt",
  "conanfile.py",
]);

/** Whether `path` is a dependency manifest or lock file (see `DEPENDENCY_MANIFESTS`), at any depth. */
export function isDependencyManifest(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    DEPENDENCY_MANIFESTS.has(name) ||
    /^requirements.*\.txt$/.test(name) ||
    /\.(?:cs|fs|vb)proj$|\.(?:gemspec|cabal)$/.test(name)
  );
}

/** A check command, in the order they run. */
export type CheckStep = "setup" | "build" | "test";

/**
 * The checks a chunk's result must pass: the build, then the tests, so a chunk that breaks an earlier feature is
 * caught even when it changes no test itself. `projectFiles` are the project's files after the chunk; while none of
 * them is a test the tests are skipped, as many test runners fail when they find nothing to run. Rust keeps unit tests
 * inside its code files, and `cargo test` passes without any, so a Cargo project always runs them.
 */
export function smokeSteps(projectFiles: readonly string[]): CheckStep[] {
  const mayHaveTests = projectFiles.some((path) => isTestFile(path) || /(?:^|\/)Cargo\.toml$/.test(path));
  return mayHaveTests ? ["build", "test"] : ["build"];
}

/** Runs `command` at `sha`; undefined when its program isn't on this computer. */
async function runOrMissing(
  worktree: Pick<CheckWorktree, "runCommandAt">,
  sha: string,
  command: Command,
): Promise<CommandResult | undefined> {
  try {
    return await worktree.runCommandAt(sha, command);
  } catch (err) {
    if (err instanceof LarkCodeError && err.message.startsWith("Could not run")) return undefined;
    throw err;
  }
}

/** Whether a command that fails on the chunk already reported all of it on the code before the chunk. */
async function failedBefore(
  worktree: Pick<CheckWorktree, "runCommandAt">,
  baseSha: string,
  { command, result }: { command: Command; result: CommandResult },
): Promise<boolean> {
  const lines = linesOf(result);
  if (lines.length === 0) return false;
  const before = await runOrMissing(worktree, baseSha, command);
  if (before === undefined || before.exitCode === 0) return false;
  const known = new Set(linesOf(before));
  return lines.every((line) => known.has(line));
}

/**
 * `worktree`, running the same steps on the same files only once: a chunk's checks are asked for by the model that
 * writes it and again by LarkCode when it hands the chunk over. `runAgain` still runs for real. Tests that fail in
 * code written on `baseSha`, but not in a test it changed, run a second time: one that then passes failed by chance,
 * and a model told of it goes looking for a fault, and changes code, that has nothing to do with the chunk.
 */
export function rememberingRuns(
  worktree: CheckWorktree,
  git: Pick<GitHelper, "treeOf" | "changedFiles" | "tryShowFile">,
  baseSha: string,
  verify = "",
) {
  /** Runs the checks the chunk's own check list names, on code whose build and tests pass (see `namedChecks`). */
  const runNamed = async (sha: string, outcome: CheckOutcome): Promise<CheckOutcome> => {
    if (!outcome.ok || !outcome.passed.includes("build")) return outcome;
    const known = (["build", "test"] as const).flatMap((step) => {
      const command = worktree.commandFor(step);
      return command === undefined ? [] : [command];
    });
    for (const command of await namedChecks(verify, (path) => git.tryShowFile(sha, path), known)) {
      const result = await runOrMissing(worktree, sha, command);
      if (result?.exitCode === 0) continue;
      const failed = result && ({ ok: false, step: "test", command, result } as const);
      if (!failed || result.timedOut || couldNotRunHere(result.output) || isEnvironmentFailure(failed)) {
        narrate(
          `I couldn't try \`${command.join(" ")}\` in the copy LarkCode checks the chunk in, so run it yourself.`,
        );
        continue;
      }
      // A linter the project never passed says nothing about the chunk.
      if (await failedBefore(worktree, baseSha, failed)) continue;
      return failed;
    }
    return outcome;
  };
  const runSettled = async (sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> =>
    runNamed(sha, await runTested(sha, steps));
  const runTested = async (sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> => {
    const outcome = await worktree.run(sha, steps);
    if (outcome.ok || outcome.step !== "test" || outcome.result.timedOut || sha === baseSha) return outcome;
    const tests = (await git.changedFiles(baseSha, sha, ["."])).filter(isTestFile).map((path) => basename(path));
    const lines = linesOf(outcome.result);
    if (lines.length === 0 || lines.some((line) => tests.some((test) => line.includes(test)))) return outcome;
    const again = await worktree.runAgain(sha, ["test"]);
    if (!again.ok) return outcome;
    const onceFailed = lines[0] ?? "";
    narrate(`A test failed once and passed when run again, so it depends on timing or on another test: ${onceFailed}`);
    return { ok: true, passed: [...steps], skipped: [], onceFailed };
  };

  /** The runs of each tree, with the steps each was for. */
  const runs = new Map<string, { steps: readonly CheckStep[]; outcome: Promise<CheckOutcome> }[]>();
  const runsOf = async (sha: string) => {
    const tree = await git.treeOf(sha);
    const known = runs.get(tree) ?? [];
    runs.set(tree, known);
    return known;
  };
  return {
    /** Checks `sha` in the time until the first `run`, which stops it: for the project a chunk is written on. */
    runAhead: async (sha: string, steps: readonly CheckStep[]): Promise<void> => {
      const known = await runsOf(sha);
      const outcome = await worktree.runAhead(sha, steps);
      if (outcome !== undefined) known.push({ steps, outcome: Promise.resolve(outcome) });
    },
    run: async (sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> => {
      const known = await runsOf(sha);
      const same = known.find((run) => steps.every((step, i) => run.steps[i] === step));
      if (same) return outcomeUpTo(await same.outcome, steps);
      const outcome = runSettled(sha, steps);
      known.push({ steps, outcome });
      return outcome;
    },
    runAgain: (sha: string, steps: readonly CheckStep[]) => worktree.runAgain(sha, steps),
    runCommandAt: (sha: string, command: Command, trial?: Trial) => worktree.runCommandAt(sha, command, trial),
    commandFor: (step: CheckStep) => worktree.commandFor(step),
  };
}

/** What `outcome`, of a run that began with `steps`, would have been had it ended with them. */
function outcomeUpTo(outcome: CheckOutcome, steps: readonly CheckStep[]): CheckOutcome {
  const only = (done: readonly CheckStep[]) => done.filter((step) => steps.includes(step));
  if (outcome.ok) return { ...outcome, passed: only(outcome.passed), skipped: only(outcome.skipped) };
  // Everything before the step that failed has passed, or has no command.
  return steps.includes(outcome.step) ? outcome : { ok: true, passed: [...steps], skipped: [] };
}

/** What went wrong in a failed smoke test, as the end of "After this chunk ...". */
export function smokeProblem(outcome: Extract<CheckOutcome, { ok: false }>): string {
  return outcome.step === "test" ? "the tests fail" : "the project doesn't build";
}

/** How a command ended. `exitCode` is null when it was killed (timed out or aborted). */
export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  /** Interleaved stdout and stderr, cut to the last `MAX_CHECK_OUTPUT_CHARS` characters. */
  output: string;
  /**
   * The lines of the whole output that name a failure (see `failureLines`), up to `MAX_FAILURE_LINES`, including
   * those cut from `output`. Absent from results saved before LarkCode collected them.
   */
  failureLines?: string[];
  /**
   * The first `MAX_CHECK_OUTPUT_HEAD_CHARS` characters, set only when the output was too long to keep whole, so the
   * start that `output` cut is still seen.
   */
  head?: string;
}

/**
 * Collects the failure lines of a command's output as it streams in, so they survive when the output itself is cut
 * to its end.
 */
export class FailureLineCollector {
  private partial = "";
  private readonly lines = new Set<string>();

  /** Adds a piece of output, which may end in the middle of a line. */
  add(text: string): void {
    const parts = (this.partial + text).split("\n");
    this.partial = parts.pop() ?? "";
    for (const line of parts) this.keep(line);
  }

  /** The failure lines seen so far, including an unfinished last line, in the order they appeared. */
  result(): string[] {
    if (this.partial !== "") this.keep(this.partial);
    this.partial = "";
    return [...this.lines];
  }

  private keep(raw: string): void {
    const line = raw.replace(ANSI_PATTERN, "").trimEnd();
    if (this.lines.size < MAX_FAILURE_LINES && FAILURE_LINE_PATTERN.test(line)) this.lines.add(line.trim());
  }
}

/** The lines of `output` that name a failure (see `FailureLineCollector`). */
export function failureLines(output: string): string[] {
  const collector = new FailureLineCollector();
  collector.add(output);
  return collector.result();
}

/**
 * The failure lines of `chunk`'s run that `base`'s run of the same command doesn't have. Durations are ignored, so a
 * test that took longer this time still matches.
 */
export function newFailureLines(chunk: CommandResult, base: CommandResult): string[] {
  const known = new Set(linesOf(base).map(withoutDurations));
  return linesOf(chunk).filter((line) => !known.has(withoutDurations(line)));
}

function linesOf(result: CommandResult): string[] {
  return result.failureLines ?? failureLines(result.output);
}

function withoutDurations(line: string): string {
  return line.replace(/\d+(?:\.\d+)?\s?(?:ms|s)\b/g, "#");
}

/** Time limit for a command that runs one thing, such as a test file. */
export const SINGLE_COMMAND_TIMEOUT_MS = 60_000;

/** Options for `runCommand`. */
export interface RunCommandOptions {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs: number;
  /** Stops the command, as `timeoutMs` does, once it has printed nothing for this long. Unset: silence is fine. */
  silenceTimeoutMs?: number;
  /** Told of each piece of output as it comes, which may end in the middle of a line. */
  onOutput?: (text: string) => void;
  signal?: AbortSignal;
}

/**
 * Runs a project command and reports how it ended. A failing or timed-out command is a normal result, since that is
 * what checks are for. No shell is involved on macOS and Linux; on Windows, `cross-spawn` finds the program through
 * PATHEXT and runs `.cmd` shims such as `npm` with each argument escaped, which plain `spawn` refuses to do.
 * Nothing the command started outlives it.
 * @throws LarkCodeError when the program can't be started at all, which is a config problem rather than a failure.
 */
export function runCommand(command: Command, options: RunCommandOptions): Promise<CommandResult> {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("runCommand needs a program to run");
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    let output = "";
    let head = "";
    let total = 0;
    const failures = new FailureLineCollector();
    const append = (data: Buffer) => {
      const text = data.toString("utf8");
      failures.add(text);
      if (head.length < MAX_CHECK_OUTPUT_HEAD_CHARS) head = (head + text).slice(0, MAX_CHECK_OUTPUT_HEAD_CHARS);
      total += text.length;
      output = (output + text).slice(-MAX_CHECK_OUTPUT_CHARS);
      silence?.refresh();
      options.onOutput?.(text);
    };
    let child: ChildProcess;
    try {
      child = startCommand(program, args, {
        cwd: options.cwd,
        env: definedEntries(options.env),
        stdio: ["ignore", "pipe", "pipe"],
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
    let hasTimedOut = false;
    const timeOut = () => {
      hasTimedOut = true;
      void stopProcesses(child);
    };
    const timer = setTimeout(timeOut, options.timeoutMs);
    const silence = options.silenceTimeoutMs === undefined ? undefined : setTimeout(timeOut, options.silenceTimeoutMs);
    const clearTimers = () => {
      clearTimeout(timer);
      clearTimeout(silence);
    };
    // Aborts are the caller's to handle. It may remove the command's folder next, so everything has to have stopped.
    const onAbort = () => void stopProcesses(child).then(() => reject(abortError(signal)));
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = () => {
      clearTimers();
      signal?.removeEventListener("abort", onAbort);
    };
    let hasFailedToStart = false;
    child.on("error", (err) => {
      settle();
      // On Windows, cross-spawn runs a program it can't find through cmd.exe, which starts (so there is a pid) and
      // exits 1; cross-spawn then reports ENOENT in place of the exit. Either way the program never ran.
      if (child.pid === undefined || hasErrorCode(err, "ENOENT")) {
        hasFailedToStart = true;
        reject(cannotStart(program, err));
      }
    });
    // A process left behind holds the output open, so "close" would only come once it ends.
    let leftovers = Promise.resolve();
    child.on("exit", () => {
      leftovers = stopLeftovers(child);
    });
    child.on("close", async (code) => {
      clearTimers();
      await leftovers;
      settle();
      if (signal?.aborted || hasFailedToStart) return;
      const wasCut = total > MAX_CHECK_OUTPUT_CHARS;
      resolve({
        exitCode: hasTimedOut ? null : code,
        timedOut: hasTimedOut || code === null,
        output,
        failureLines: failures.result(),
        ...(wasCut ? { head } : {}),
      });
    });
  });
}

function abortError(signal: AbortSignal | undefined): Error {
  const error = new Error("The operation was aborted", { cause: signal?.reason });
  error.name = "AbortError";
  return error;
}

function cannotStart(program: string, cause: unknown): LarkCodeError {
  const reason = hasErrorCode(cause, "ENOENT")
    ? "it was not found"
    : cause instanceof Error
      ? cause.message
      : String(cause);
  return new LarkCodeError(
    `Could not run "${program}" (${reason}). Check that it is installed and on PATH, or change the project's ` +
      "check commands in Settings.",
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
export function apiKeyEnvNames(config: Pick<Config, "models">): string[] {
  return Object.values(config.models).flatMap((ref) => (ref?.apiKeyEnv ? [ref.apiKeyEnv] : []));
}

/** The result of running some check steps on one commit. Steps without a configured command are skipped. */
export type CheckOutcome =
  | {
      ok: true;
      passed: CheckStep[];
      skipped: CheckStep[];
      /** A failure that was gone when the tests ran again (see `rememberingRuns`). */
      onceFailed?: string;
    }
  | { ok: false; step: CheckStep; command: Command; result: CommandResult };

/**
 * Output that says the environment, not the code, is at fault: a program that isn't installed or dependencies that
 * were never installed. Asking a model for different code can't fix these.
 */
const ENVIRONMENT_FAILURE_PATTERN =
  /command not found|is not recognized as an internal or external command|spawn ENOENT|node_modules missing|did you mean to install|Could not run "|No module named|cannot find (?:the )?(?:path|program)/i;

/** Whether a failed check looks like a missing tool or uninstalled dependencies rather than broken code. */
export function isEnvironmentFailure(outcome: Extract<CheckOutcome, { ok: false }>): boolean {
  return outcome.result.exitCode === 127 || ENVIRONMENT_FAILURE_PATTERN.test(outcome.result.output);
}

/**
 * `worktree.run`, but a check command that can't be started at all (not installed, not on PATH) comes back as a
 * failed outcome with exit code 127, like a shell's "command not found", instead of throwing.
 */
export async function runChecks(
  worktree: Pick<CheckWorktree, "run" | "commandFor">,
  sha: string,
  steps: readonly CheckStep[],
): Promise<CheckOutcome> {
  try {
    return await worktree.run(sha, steps);
  } catch (err) {
    if (!(err instanceof LarkCodeError) || !err.message.startsWith("Could not run")) throw err;
    const step = steps.find((s) => worktree.commandFor(s) !== undefined) ?? steps[0] ?? "build";
    return {
      ok: false,
      step,
      command: worktree.commandFor(step) ?? [],
      result: { exitCode: 127, timedOut: false, output: err.message },
    };
  }
}

/**
 * The first line of a failed check's output worth showing: its first failure line (see `failureLines`), else the
 * first line that mentions an error, not the command's echo.
 */
export function failureSummary(outcome: Extract<CheckOutcome, { ok: false }>): string {
  const lines = outcome.result.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(">") && !/^(Scope:|.* build\$ |.* build: Done$)/.test(line));
  const error =
    linesOf(outcome.result)[0] ??
    lines.find((line) => /error|not found|cannot|failed|missing|ENOENT/i.test(line)) ??
    lines.at(-1);
  const how = outcome.result.timedOut ? "timed out" : `failed (exit code ${outcome.result.exitCode})`;
  return `The ${outcome.step} command \`${outcome.command.join(" ")}\` ${how}${error ? `: ${error}` : ""}`;
}

/**
 * Remembers how checks ended, so a step that is run again after being interrupted doesn't rerun checks it had
 * finished. `key` names exactly what ran: the files, the steps and their commands.
 */
export interface CheckCache {
  /** The saved outcome for `key`, or `run()`'s, which is saved unless the run was aborted. */
  remember(key: string, run: () => Promise<CheckOutcome>): Promise<CheckOutcome>;
  /** The same for a single command, such as one test: its output has times in it, so a second run is never the same. */
  rememberCommand(key: string, run: () => Promise<CommandResult>): Promise<CommandResult>;
}

/** One finished check command, for the log (see `logCheckRun`). */
export interface CheckRun {
  step: CheckStep;
  ms: number;
  result: CommandResult;
}

/** A throwaway test: code a model wrote to try something, which is part of no chunk. */
export interface Trial {
  path: string;
  content: string;
}

/** Options for `CheckWorktree`. */
export interface CheckWorktreeOptions {
  checks: Checks | undefined;
  /** Called after every command that ran, such as `logCheckRun(store)`. */
  onRun?: (run: CheckRun) => Promise<void>;
  /** Called after every throwaway test, such as `logTrial(store)`. */
  onTrial?: (trial: Trial, result: CommandResult) => Promise<void>;
  /** Where finished check runs are remembered (see `CheckCache`). */
  cache?: CheckCache;
  /** The environment commands run with; scrub it with `scrubEnv` first. */
  env: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}

/** What the name of a check folder starts with; the id of the process it belongs to follows. */
const CHECK_FOLDER = "larkcode-check-";
let orphansRemoved: Promise<void> | undefined;

/** Removes the check folders in `parent` of LarkCode processes that ended without removing them. Never throws. */
export async function removeOrphanedFolders(parent: string): Promise<void> {
  const names = await readdir(parent).catch(() => []);
  for (const name of names) {
    const pid = name.startsWith(CHECK_FOLDER) ? /^(\d+)-/.exec(name.slice(CHECK_FOLDER.length))?.[1] : undefined;
    if (pid === undefined || isRunning(Number(pid))) continue;
    // One that can't be removed now is tried again next time.
    await rm(join(parent, name), { recursive: true, force: true }).catch(() => {});
  }
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (err) {
    // Anything else, such as EPERM, means that there is a process.
    return !hasErrorCode(err, "ESRCH");
  }
}

/**
 * A temporary linked worktree of the project where check commands run against answer-key commits, so the user's
 * working tree is never touched. Created on first use; always call `dispose()` (in a `finally`).
 */
export class CheckWorktree {
  private dir: string | undefined;
  private projectDir: string | undefined;
  /** The dependency manifests (path and blob id) the setup command last ran against in this worktree. */
  private setUpFor: string | undefined;
  /** The project's lockfiles that setup rewrote, as it left them. */
  private rewrittenLockfiles: FileContent[] = [];
  /** How many runs someone waits for are going on: nothing starts ahead in the same folder meanwhile. */
  private active = 0;
  /** The setup of `runAhead`, which every run waits for. */
  private starting: Promise<unknown> = Promise.resolve();
  /** The checks `runAhead` goes on with, which a run stops. */
  private ahead: { stop: AbortController; done: Promise<unknown> } | undefined;
  /** Stops commands besides the options' signal, for as long as it is set (see `limitTo`). */
  private limit: AbortSignal | undefined;

  constructor(
    private readonly git: GitHelper,
    private readonly options: CheckWorktreeOptions,
  ) {}

  /** Has `signal` stop the commands run from now on too, until the next call: the worktree outlives work with a time limit. */
  limitTo(signal: AbortSignal | undefined): void {
    this.limit = signal;
  }

  /** What stops a command: the step's signal, the time limit and `stop`, as far as there are any. */
  private stoppedBy(stop?: AbortSignal): AbortSignal {
    return AbortSignal.any([this.options.signal, this.limit, stop].filter((signal) => signal !== undefined));
  }

  /** Whether the config has a command for `step`. */
  hasCommand(step: CheckStep): boolean {
    return this.options.checks?.[step] !== undefined;
  }

  /** The configured command for `step`, if any. */
  commandFor(step: CheckStep): Command | undefined {
    return this.options.checks?.[step];
  }

  /** Checks out `sha` in the worktree and runs `steps` in order, stopping at the first failure. */
  async run(sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> {
    const { cache, checks } = this.options;
    if (!cache) return this.runUncached(sha, steps);
    // The tree, not the commit: a commit made again from the same files has a new date, so a new sha.
    const key = JSON.stringify({ tree: await this.git.treeOf(sha), steps, checks: checks ?? null });
    return cache.remember(key, () => this.runUncached(sha, steps));
  }

  /**
   * Runs `steps` again for real, ignoring any remembered outcome: a second run tells a flaky failure from a real one.
   */
  async runAgain(sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome> {
    return this.runUncached(sha, steps);
  }

  /**
   * Runs `steps` for real. Setup follows the dependencies rather than the caller: it runs before a build or test
   * whenever the worktree hasn't been set up for `sha`'s dependency manifests yet (a fresh worktree, a resumed step
   * whose earlier setup came from the cache, or a chunk that adds a package), and is skipped when it already has.
   */
  private async runUncached(sha: string, requested: readonly CheckStep[]): Promise<CheckOutcome> {
    this.active += 1;
    try {
      await this.stopAhead();
      return await this.runNow(sha, requested);
    } finally {
      this.active -= 1;
    }
  }

  private async stopAhead(): Promise<void> {
    await this.starting;
    this.ahead?.stop.abort();
    await this.ahead?.done;
  }

  /** A second worktree with the same checks, for work that can go on while this one is in use. Dispose of it too. */
  another(): CheckWorktree {
    return new CheckWorktree(this.git, { ...this.options, cache: undefined, signal: this.stoppedBy() });
  }

  /**
   * Uses the time a model is still writing to install `sha`'s dependencies and run `steps`. The first run waits for the
   * install and stops the rest. Undefined when it was stopped or couldn't run: whoever needs the outcome runs it again.
   */
  async runAhead(sha: string, steps: readonly CheckStep[]): Promise<CheckOutcome | undefined> {
    if (this.active > 0) return undefined;
    const setup = this.runNow(sha, ["setup"]).catch(() => undefined);
    this.starting = setup;
    const stop = new AbortController();
    const outcome = setup.then((done) => {
      if (!done?.ok) return done;
      return stop.signal.aborted ? undefined : this.runNow(sha, steps, stop.signal).catch(() => undefined);
    });
    this.ahead = { stop, done: outcome };
    return outcome;
  }

  private async runNow(sha: string, requested: readonly CheckStep[], stop?: AbortSignal): Promise<CheckOutcome> {
    const dir = await this.checkout(sha);
    const manifests = await this.manifestsAt(sha);
    const needsSetup = this.hasCommand("setup") && manifests !== this.setUpFor;
    const others = requested.filter((step) => step !== "setup");
    const steps: CheckStep[] =
      needsSetup && (others.length > 0 || requested.includes("setup")) ? ["setup", ...others] : others;
    const passed: CheckStep[] = [];
    const skipped: CheckStep[] = [];
    if (requested.includes("setup") && !steps.includes("setup")) passed.push("setup");
    for (const step of steps) {
      const command = this.options.checks?.[step];
      if (!command) {
        skipped.push(step);
        continue;
      }
      const startedAt = Date.now();
      const key = uniqueActivityKey("check");
      const shown = `\`${command.join(" ")}\``;
      reportActivity({ key, message: `Running ${shown} (${step})...` });
      const run = (toRun: Command) =>
        runCommand(toRun, {
          cwd: dir,
          env: { ...CHECK_ENV, ...this.options.env },
          timeoutMs: this.options.checks?.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
          signal: this.stoppedBy(stop),
        });
      // An install that is stopped half way leaves the folder unfit for the files it was set up for before.
      if (step === "setup") this.setUpFor = undefined;
      let result = await run(command);
      const updating = step === "setup" && !result.timedOut ? lockUpdatingInstall(command) : undefined;
      // `npm ci` refuses a manifest that its lockfile doesn't match yet, and only LarkCode may write the lockfile.
      if (result.exitCode !== 0 && updating !== undefined) result = await run(updating);
      const ms = Date.now() - startedAt;
      reportActivity({ key, message: `${shown} ${checkResultText(result)} in ${formatDuration(ms)}`, done: true });
      await this.options.onRun?.({ step, ms, result });
      if (result.exitCode !== 0) return { ok: false, step, command, result };
      if (step === "setup") {
        this.setUpFor = manifests;
        this.rewrittenLockfiles = await this.lockfilesChangedIn(dir, sha);
      }
      passed.push(step);
    }
    return { ok: true, passed, skipped };
  }

  /**
   * The lockfiles of `sha` as installing its dependencies leaves them, when that changes them: `sha` changed a manifest
   * and not its lockfile. Installs first where that hasn't happened yet; none when the install fails.
   */
  async updatedLockfiles(sha: string): Promise<readonly FileContent[]> {
    if (!this.hasCommand("setup")) return [];
    const manifests = await this.manifestsAt(sha);
    if (this.setUpFor !== manifests) await this.prepare(sha);
    return this.setUpFor === manifests ? this.rewrittenLockfiles : [];
  }

  private async lockfilesChangedIn(dir: string, sha: string): Promise<FileContent[]> {
    // A new project has none in `sha`: installing its first packages makes it.
    const made = await this.git.untrackedLockfiles(dir);
    const paths = [...(await this.git.listFilesAt(sha)).filter(isLockfile), ...made];
    const files = await Promise.all(
      paths.map(async (path) => {
        const [before, content] = await Promise.all([
          this.git.tryShowFile(sha, path),
          readFile(join(dir, ...path.split("/")), "utf8").catch(() => undefined),
        ]);
        return content === undefined || isSameText(before, content) ? [] : [{ path, content }];
      }),
    );
    return files.flat();
  }

  private async manifestsAt(sha: string): Promise<string> {
    const ids = await this.git.blobIds(sha);
    return JSON.stringify([...ids].filter(([path]) => isDependencyManifest(path)).sort());
  }

  /**
   * Checks out `sha` in the worktree with its dependencies installed (running the setup command when they changed),
   * and returns the project's folder there, such as for opening its UI. A failed setup still returns the folder.
   */
  async prepare(sha: string): Promise<string> {
    await this.runUncached(sha, ["setup"]);
    if (this.projectDir === undefined) throw new Error("CheckWorktree.prepare: the worktree wasn't created");
    return this.projectDir;
  }

  /** Runs `command` on `sha`, with its dependencies installed, such as for one test file. */
  async runCommandAt(sha: string, command: Command, trial?: Trial): Promise<CommandResult> {
    const { cache } = this.options;
    if (!cache) return this.runCommandUncached(sha, command, trial);
    const key = JSON.stringify({ tree: await this.git.treeOf(sha), command });
    return cache.rememberCommand(key, () => this.runCommandUncached(sha, command, trial));
  }

  private async runCommandUncached(sha: string, command: Command, trial?: Trial): Promise<CommandResult> {
    const cwd = await this.prepare(sha);
    const { env, onTrial } = this.options;
    const guarded = trial ? await sandboxed(command, { dir: this.dir ?? cwd, project: this.git.cwd }) : command;
    const result = await trackActivity(`Running \`${command.join(" ")}\``, () =>
      runCommand(guarded, {
        cwd,
        env: { ...CHECK_ENV, ...env },
        signal: this.stoppedBy(),
        timeoutMs: SINGLE_COMMAND_TIMEOUT_MS,
      }),
    );
    if (trial) await onTrial?.(trial, result);
    return result;
  }

  /**
   * Runs a command of the config's on `sha` as its checks run: dependencies installed, the same limit, `env` added.
   * `signal` stops it too.
   */
  async runCheckCommandAt(
    sha: string,
    command: Command,
    { env = {}, signal }: { env?: Readonly<Record<string, string>>; signal?: AbortSignal } = {},
  ): Promise<CommandResult> {
    const cwd = await this.prepare(sha);
    const { checks } = this.options;
    return trackActivity(`Running \`${command.join(" ")}\``, () =>
      runCommand(command, {
        cwd,
        env: { ...CHECK_ENV, ...this.options.env, ...env },
        signal: eitherSignal(this.stoppedBy(), signal),
        timeoutMs: checks?.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
      }),
    );
  }

  /** Removes the worktree and its folder. Safe to call more than once, or when it was never created. */
  async dispose(): Promise<void> {
    await this.stopAhead();
    const dir = this.dir;
    if (dir === undefined) return;
    this.dir = undefined;
    this.projectDir = undefined;
    this.setUpFor = undefined;
    // A tool that was just stopped can still be writing here, so this tries again for a moment. What stays is removed
    // by a later run (see `removeOrphanedFolders`): it mustn't cost the work done here, or hide why that failed.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    // Without the session's signal: after Ctrl-C the cleanup must still run, or git keeps a stale worktree entry. Git
    // drops the entry even when it can't remove the folder.
    await new GitHelper(this.git.cwd).removeWorktree(dir).catch(() => {});
  }

  private async checkout(sha: string): Promise<string> {
    if (this.dir !== undefined && this.projectDir !== undefined) {
      await new GitHelper(this.dir, { signal: this.options.signal }).checkoutClean(sha);
    } else {
      // Behind the work: a folder with installed dependencies takes a while to remove.
      orphansRemoved ??= removeOrphanedFolders(tmpdir());
      const dir = await mkdtemp(join(tmpdir(), `${CHECK_FOLDER}${process.pid}-`));
      this.dir = dir;
      await this.git.addWorktree(dir, sha);
      // Run commands from the project's folder, which may sit below the repository's top.
      this.projectDir = join(dir, ...(await this.git.prefix()).split("/").filter((part) => part !== ""));
    }
    await this.fillEnvFiles(sha, this.projectDir);
    return this.projectDir;
  }

  /**
   * Gives the env files checked out in `projectDir` the user's values, as writing a chunk would (see `restoreFile`),
   * so the checks run against the settings the user's own project has. The worktree is temporary.
   */
  private async fillEnvFiles(sha: string, projectDir: string): Promise<void> {
    for (const path of (await this.git.listFilesAt(sha)).filter(isEnvFile)) {
      const target = join(projectDir, ...path.split("/"));
      const hidden = await readFile(target, "utf8");
      await writeFile(target, fillEnvValues(hidden, await readUserFile(this.git.cwd, path)));
    }
  }
}

/**
 * Describes a failed check for the user and, as retry feedback, for the model: the failure lines from the whole output
 * that its kept end no longer shows, then that end. `onlyLines`, when set, replaces the failure lines: the ones the
 * chunk added, when the same check already failed before it.
 */
export function describeFailure(outcome: Extract<CheckOutcome, { ok: false }>, onlyLines?: readonly string[]): string {
  const how = outcome.result.timedOut ? "timed out" : `exited with code ${outcome.result.exitCode}`;
  const output = outcome.result.output.trim() || "(no output)";
  const lines = (onlyLines ?? linesOf(outcome.result)).filter((line) => onlyLines || !output.includes(line));
  const heading =
    onlyLines === undefined
      ? "Failures earlier in the output"
      : "New failures (the others were already there before this chunk; leave them)";
  const failures = lines.length === 0 ? "" : `\n${heading}:\n${lines.join("\n")}`;
  const head = outcome.result.head === undefined ? "" : `\nOutput (start):\n${outcome.result.head.trim()}\n[...]`;
  const tail = head === "" ? "Output" : "Output (end)";
  return `The ${outcome.step} command \`${outcome.command.join(" ")}\` ${how}.${failures}${head}\n${tail}:\n${output}`;
}

/** How a failed check compares with the same checks on the commit before the chunk. */
export type BaseComparison =
  /** The base passed the step, or failed an earlier one: the chunk caused the failure. */
  | { kind: "new" }
  /** The base failed the same step, and the chunk's run names no failure the base's doesn't. */
  | { kind: "pre-existing" }
  /** The base failed the same step, but the chunk's run names these failures too. */
  | { kind: "added"; lines: string[] };

/**
 * Runs the checks that failed on a chunk against the commit it applies to, to tell failures the chunk caused from
 * ones the project already had (a test that times out on this machine, a package that was already broken). The run is
 * cached by tree like any other, so it costs one run per base at most. Failed tests are the chunk's when the base has
 * none in `base.files`: its test command then fails for want of tests, which says nothing about the chunk's.
 */
export async function compareWithBase(
  worktree: Pick<CheckWorktree, "run" | "commandFor">,
  base: { sha: string; files: readonly string[] },
  failed: Extract<CheckOutcome, { ok: false }>,
): Promise<BaseComparison> {
  if (failed.step === "test" && !smokeSteps(base.files).includes("test")) return { kind: "new" };
  const order: CheckStep[] = ["setup", "build", "test"];
  const steps = order.slice(0, order.indexOf(failed.step) + 1);
  const before = await runChecks(worktree, base.sha, steps);
  if (before.ok || before.step !== failed.step) return { kind: "new" };
  const lines = newFailureLines(failed.result, before.result);
  return lines.length === 0 ? { kind: "pre-existing" } : { kind: "added", lines };
}

/**
 * A failed test run without what `base`, the project before the plan or chunk, already failed: undefined when the
 * run names nothing new, else the failure described with only its new lines. Setup and build failures are never
 * excused here.
 */
export async function newTestFailure(
  worktree: Pick<CheckWorktree, "run" | "commandFor">,
  base: { sha: string; files: readonly string[] },
  failed: Extract<CheckOutcome, { ok: false }>,
): Promise<string | undefined> {
  if (failed.step !== "test") return describeFailure(failed);
  const comparison = await compareWithBase(worktree, base, failed);
  if (comparison.kind === "pre-existing") return undefined;
  return describeFailure(failed, comparison.kind === "added" ? comparison.lines : undefined);
}

/** How a check command ended, for a progress line: "passed", "failed (exit code 1)", "timed out". */
export function checkResultText(result: CommandResult): string {
  if (result.timedOut) return "timed out";
  return result.exitCode === 0 ? "passed" : `failed (exit code ${result.exitCode})`;
}

function definedEntries(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/** Whether two texts are the same but for line endings, which git may convert on checkout, and the last newline. */
function isSameText(a: string | undefined, b: string): boolean {
  const plain = (text: string) => text.replaceAll("\r\n", "\n").trimEnd();
  return a !== undefined && plain(a) === plain(b);
}
