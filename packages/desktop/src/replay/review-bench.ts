import { rm } from "node:fs/promises";
import {
  apiKeyEnvNames,
  CheckWorktree,
  HARNESS_FILES,
  reviewChunkLogic,
  scrubEnv,
  singleTestRunner,
} from "@larkcode/core";
import { type BenchOptions, type HiddenScore, scoreCommit } from "./bench.js";
import { type ReplayUsage, usageByRole } from "./replay.js";
import { forEachSavedChunk, type SavedChunk, type SavedChunksOptions } from "./saved-chunks.js";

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
  extends SavedChunksOptions,
    Pick<BenchOptions, "providersFor" | "env" | "rounds" | "signal"> {
  /** See `LogicReviewContext.maxThinkingTokens`. */
  maxThinkingTokens?: number;
  onRun?: (run: ReviewRun) => void;
}

/** How many chunks are reviewed at once. */
const AT_ONCE = 6;

/** Reviews every chunk in `resultDirs`, `rounds` times each. `workDir` is as in `runBench`. */
export async function runReviewBench(options: ReviewBenchOptions): Promise<ReviewRun[]> {
  const runs: ReviewRun[] = [];
  await forEachSavedChunk(options, AT_ONCE, async (saved) => {
    runs.push(...(await reviewChunk(options, saved)));
  });
  return runs;
}

async function reviewChunk(options: ReviewBenchOptions, saved: SavedChunk): Promise<ReviewRun[]> {
  const { name, taskDir, root, git, store, baseSha, sha, spec, chunk, files } = saved;
  const env = scrubEnv(options.env, apiKeyEnvNames({ models: options.models }));
  const score = await scoreCommit(taskDir, { root, sha, env });
  const { checks } = await store.readConfig();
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
