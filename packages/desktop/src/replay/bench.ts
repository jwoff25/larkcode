import { cp, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiKeyEnvNames,
  errorMessage,
  GitHelper,
  HARNESS_FILES,
  HarnessStore,
  initHarness,
  projectStateDir,
  runCommand,
  scrubEnv,
} from "@larkcode/core";
import { ChecksSchema, type Config, PlanChunkSchema } from "@larkcode/schema";
import { z } from "zod";
import { type ReplayOptions, type ReplayRun, replayChunk } from "./replay.js";

// Writes the chunks of the small projects in `bench/` with real models, and scores each result with tests the model
// never sees: for telling whether a change to how chunks are written makes them better, and for which kinds of work.

/** The id of the only chunk of a task's plan. */
const CHUNK_ID = "001";
const HIDDEN = "hidden";
type Env = ReplayOptions["env"];
const HIDDEN_TIMEOUT_MS = 60_000;

/** `task.json`: what a task asks for. */
const BenchTaskSchema = z.strictObject({
  /** The High Level Design, or the request of a small change. */
  spec: z.string().min(1),
  checks: ChecksSchema,
  chunk: PlanChunkSchema.omit({ id: true, dependsOn: true, status: true, attempts: true, boilerplate: true }),
});

/** How a version of a task's project did in its hidden tests. */
export interface HiddenScore {
  passed: number;
  total: number;
  /** The names of the tests that failed. */
  failed: string[];
}

/** One chunk of the benchmark, written once. */
export interface BenchRun extends ReplayRun {
  task: string;
  /** Which of the task's runs this is, from 1. */
  round: number;
  /** Undefined when no chunk was written. */
  score: HiddenScore | undefined;
}

/** What `runBench` needs. */
export interface BenchOptions extends Pick<ReplayOptions, "starts" | "workDir" | "providersFor" | "env" | "signal"> {
  /** The folder of the tasks. */
  benchDir: string;
  tasks: readonly string[];
  /** How often each task is written each way: the same model does better or worse from one time to the next. */
  rounds: number;
  /** The models that write the chunks. */
  models: Config["models"];
  onNote?: (run: string, note: string) => void;
  onRun?: (run: BenchRun) => Promise<void>;
}

/** The names of the tasks in `benchDir`. */
export async function benchTasks(benchDir: string): Promise<string[]> {
  const entries = await readdir(benchDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Writes and scores every task, all tasks at once: their checks take seconds, so they hardly slow each other down.
 * `workDir` must be an empty folder that holds `LARKCODE_CONFIG_DIR`.
 */
export async function runBench(options: BenchOptions): Promise<BenchRun[]> {
  // A task that can't go on leaves the others to finish: their chunks are being paid for.
  const settled = await Promise.allSettled(options.tasks.map((task) => runTask(options, task)));
  const errors = settled.flatMap((task) => (task.status === "rejected" ? [task.reason] : []));
  if (errors.length > 0) throw new AggregateError(errors, `Not every task finished: ${errors.map(errorMessage)}`);
  return settled.flatMap((task) => (task.status === "fulfilled" ? task.value : []));
}

async function runTask(options: BenchOptions, task: string): Promise<BenchRun[]> {
  const taskDir = join(options.benchDir, task);
  const testEnv = scrubEnv(options.env, apiKeyEnvNames({ models: options.models }));
  const runs: BenchRun[] = [];
  for (let round = 1; round <= options.rounds; round++) {
    const projectRoot = join(options.workDir, "tasks", `${task}-${round}`);
    await setUpTask(taskDir, projectRoot, options.models);
    const { runs: written } = await replayChunk({
      ...options,
      projectRoot,
      stateDir: projectStateDir(projectRoot),
      chunk: CHUNK_ID,
      onRun: undefined,
      onNote: (start, note) => options.onNote?.(`${task} ${round} ${start}`, note),
    });
    for (const replayed of written) {
      const { result } = replayed;
      const score = result.ok ? await scoreCommit(taskDir, { ...result, env: testEnv }) : undefined;
      const run = { ...replayed, task, round, score };
      await options.onRun?.(run);
      runs.push(run);
    }
  }
  return runs;
}

/** Makes `root` the task's project, with its design approved and its only chunk about to be written. */
export async function setUpTask(taskDir: string, root: string, models: Config["models"]): Promise<void> {
  const task = BenchTaskSchema.parse(JSON.parse(await readFile(join(taskDir, "task.json"), "utf8")));
  await cp(join(taskDir, "project"), root, { recursive: true });
  const { env } = process;
  const git = async (...args: string[]) => {
    const { exitCode, output } = await runCommand(["git", ...args], { cwd: root, env, timeoutMs: HIDDEN_TIMEOUT_MS });
    if (exitCode !== 0) throw new Error(`git ${args[0]} failed: ${output}`);
  };
  await git("init", "--quiet");
  await git("config", "user.name", "Bench");
  await git("config", "user.email", "bench@example.com");
  await git("config", "core.autocrlf", "false");
  const { config } = await initHarness(root);
  await git("add", ".");
  await git("commit", "--quiet", "-m", "Start");
  const baseSha = await new GitHelper(root).headSha();
  if (baseSha === undefined) throw new Error(`${root} has no commit`);
  const store = new HarnessStore(root);
  await store.writeConfig({ ...config, models, checks: task.checks });
  await store.writeText(HARNESS_FILES.spec, task.spec);
  await store.writePlan({
    chunks: [
      { ...task.chunk, id: CHUNK_ID, dependsOn: [], status: "approved" as const, attempts: [], boilerplate: false },
    ],
  });
  await store.writeAnswerKey({
    baseSha,
    sha: baseSha,
    files: [],
    checks: { build: "skipped", test: "skipped" },
    stages: [],
    chunking: "just-in-time",
  });
  // A replay writes a chunk that was written before again: only where it started matters.
  await store.writeChunk({
    id: CHUNK_ID,
    baseSha,
    appliedSha: baseSha,
    source: "generated",
    changes: [{ file: task.chunk.files[0] ?? "", patch: "-" }],
    summary: task.chunk.title,
    annotations: [],
    whyNotes: [],
    next: null,
    verify: task.chunk.verify,
  });
}

/** Runs a task's hidden tests on a commit, in a worktree of its own. */
export async function scoreCommit(
  taskDir: string,
  { root, sha, env }: { root: string; sha: string; env: Env },
): Promise<HiddenScore> {
  const parent = await mkdtemp(join(tmpdir(), "larkcode-bench-"));
  const dir = join(parent, "project");
  const git = new GitHelper(root);
  await git.addWorktree(dir, sha);
  try {
    return await scoreFolder(taskDir, dir, env);
  } finally {
    await git.removeWorktree(dir);
    await rm(parent, { recursive: true, force: true });
  }
}

/** Copies a task's hidden tests into `dir`, a version of its project, and runs them. */
export async function scoreFolder(taskDir: string, dir: string, env: Env): Promise<HiddenScore> {
  const hidden = join(dir, HIDDEN);
  await rm(hidden, { recursive: true, force: true });
  await mkdir(hidden);
  await cp(join(taskDir, HIDDEN), hidden, { recursive: true });
  const files = (await readdir(hidden)).filter((name) => name.endsWith(".test.mjs")).map((name) => `${HIDDEN}/${name}`);
  // In a file, because the output `runCommand` returns is cut.
  const report = join(hidden, "report.tap");
  await runCommand(["node", "--test", "--test-reporter=tap", `--test-reporter-destination=${report}`, ...files], {
    cwd: dir,
    env,
    timeoutMs: HIDDEN_TIMEOUT_MS,
  });
  return scoreOf(await readFile(report, "utf8"));
}

/** Counts the tests in Node's TAP report. A file that can't even be loaded counts as one failed test. */
export function scoreOf(tap: string): HiddenScore {
  const results = [...tap.matchAll(/^(not )?ok \d+ - (.*)$/gm)];
  const failed = results.filter(([, not]) => not).map(([, , name = ""]) => name);
  return { passed: results.length - failed.length, total: results.length, failed };
}
