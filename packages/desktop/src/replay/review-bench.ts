import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  apiKeyEnvNames,
  CheckWorktree,
  changedFiles,
  GitHelper,
  HARNESS_FILES,
  HarnessStore,
  reviewChunkLogic,
  runCommand,
  scrubEnv,
  singleTestRunner,
} from "@larkcode/core";
import { z } from "zod";
import { type BenchOptions, benchTasks, type HiddenScore, scoreCommit, setUpTask } from "./bench.js";
import { type ReplayUsage, usageByRole } from "./replay.js";

// Has the logic review read chunks that `runBench` wrote before, whose hidden tests tell what is wrong with them: for
// telling whether a change to the review finds more, cries wolf less or takes less time, without writing chunks again.

/** One review of one chunk. */
export interface ReviewRun {
  /** The chunk's folder among the results: task, round and start. */
  chunk: string;
  round: number;
  /** How the chunk does in its hidden tests now. Whether an issue is about one of its failures is for a person to say. */
  score: HiddenScore;
  issues: string[];
  ms: number;
  usage: ReplayUsage | undefined;
}

/** What `runReviewBench` needs. */
export interface ReviewBenchOptions
  extends Pick<BenchOptions, "benchDir" | "models" | "providersFor" | "env" | "rounds" | "workDir" | "signal"> {
  /** Folders of results, as `pnpm bench` saves them. */
  resultDirs: readonly string[];
  /** See `LogicReviewContext.maxThinkingTokens`. */
  maxThinkingTokens?: number;
  onRun?: (run: ReviewRun) => void;
}

const SummarySchema = z.object({ task: z.string() });

/** How many chunks are reviewed at once. */
const AT_ONCE = 6;

/** Reviews every chunk in `resultDirs`, `rounds` times each. `workDir` is as in `runBench`. */
export async function runReviewBench(options: ReviewBenchOptions): Promise<ReviewRun[]> {
  const known = new Set(await benchTasks(options.benchDir));
  const chunks: { name: string; task: string; patchFile: string }[] = [];
  for (const dir of options.resultDirs) {
    for (const name of (await readdir(dir)).sort()) {
      const { task } = SummarySchema.parse(JSON.parse(await readFile(join(dir, name, "summary.json"), "utf8")));
      if (known.has(task)) chunks.push({ name, task, patchFile: join(dir, name, "chunk.patch") });
    }
  }
  const runs: ReviewRun[] = [];
  const waiting = chunks.map((chunk, i) => ({ ...chunk, root: join(options.workDir, "tasks", `${i}-${chunk.name}`) }));
  const work = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      runs.push(...(await reviewChunk(options, next)));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return runs;
}

async function reviewChunk(
  options: ReviewBenchOptions,
  { name, task, patchFile, root }: { name: string; task: string; patchFile: string; root: string },
): Promise<ReviewRun[]> {
  const taskDir = join(options.benchDir, task);
  await setUpTask(taskDir, root, options.models);
  const git = new GitHelper(root);
  const { baseSha, sha } = await commitPatch(git, patchFile);
  const env = scrubEnv(options.env, apiKeyEnvNames({ models: options.models }));
  const score = await scoreCommit(taskDir, { root, sha, env });
  const store = new HarnessStore(root);
  const [spec, plan, { checks }] = await Promise.all([
    store.readText(HARNESS_FILES.spec),
    store.readPlan(),
    store.readConfig(),
  ]);
  const [chunk] = plan.chunks;
  if (!chunk) throw new Error(`${task} has no chunk`);
  const files = await changedFiles(git, baseSha, sha);
  const worktree = new CheckWorktree(git, { checks, env, signal: options.signal });
  const runs: ReviewRun[] = [];
  try {
    const runTest = await singleTestRunner(git, worktree, baseSha);
    for (let round = 1; round <= options.rounds; round++) {
      await rm(store.path(HARNESS_FILES.log), { force: true });
      const reviewer = (await options.providersFor(store))("planner");
      const startedAt = Date.now();
      const issues = await reviewChunkLogic(
        {
          reviewer,
          depth: "thorough",
          maxThinkingTokens: options.maxThinkingTokens,
          signal: options.signal,
          runTest: runTest && ((test) => runTest(sha, test)),
        },
        { spec, lld: "", chunk, laterChunks: [], files },
      );
      const ms = Date.now() - startedAt;
      const run = { chunk: name, round, score, issues, ms, usage: usageByRole(await store.readLog()).planner };
      options.onRun?.(run);
      runs.push(run);
    }
  } finally {
    await worktree.dispose();
  }
  return runs;
}

/** Applies a chunk's patch to its project and commits it. */
async function commitPatch(git: GitHelper, patchFile: string): Promise<{ baseSha: string; sha: string }> {
  const headSha = async () => {
    const sha = await git.headSha();
    if (sha === undefined) throw new Error(`${git.cwd} has no commit`);
    return sha;
  };
  const baseSha = await headSha();
  for (const args of [
    ["apply", "--index", patchFile],
    ["commit", "--quiet", "-m", "Chunk"],
  ]) {
    const { exitCode, output } = await runCommand(["git", ...args], {
      cwd: git.cwd,
      env: process.env,
      timeoutMs: 60_000,
    });
    if (exitCode !== 0) throw new Error(`git ${args[0]} failed for ${patchFile}: ${output}`);
  }
  return { baseSha, sha: await headSha() };
}
