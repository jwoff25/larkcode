import { rm } from "node:fs/promises";
import { type Explanation, explainWithParts, HARNESS_FILES } from "@larkcode/core";
import type { BenchOptions } from "./bench.js";
import { type ReplayUsage, usageByRole } from "./replay.js";
import { forEachSavedChunk, type SavedChunk, type SavedChunksOptions } from "./saved-chunks.js";

// Has the explainer explain chunks that `runBench` wrote before, in one answer and in two at once: for telling whether
// the two take less time, and whether they say as much.

/** One explanation of one chunk. */
export interface ExplainRun {
  /** The chunk's folder among the results: task, round and start. */
  chunk: string;
  round: number;
  way: "whole" | "parts";
  /** How many lines the chunk adds. */
  addedLines: number;
  ms: number;
  usage: ReplayUsage | undefined;
  explanation: Explanation;
}

/** What `runExplainBench` needs. */
export interface ExplainBenchOptions
  extends SavedChunksOptions,
    Pick<BenchOptions, "providersFor" | "rounds" | "signal"> {
  onRun?: (run: ExplainRun) => void;
}

/** How many chunks are explained at once: few, so the requests don't slow each other down. */
const AT_ONCE = 2;

/** From how many added lines on each way writes two answers. */
const MIN_LINES = { whole: Number.POSITIVE_INFINITY, parts: 0 } as const;

/** Explains every chunk in `resultDirs` both ways, `rounds` times each. `workDir` is as in `runBench`. */
export async function runExplainBench(options: ExplainBenchOptions): Promise<ExplainRun[]> {
  const runs: ExplainRun[] = [];
  await forEachSavedChunk(options, AT_ONCE, async (saved) => {
    for (let round = 1; round <= options.rounds; round++) {
      // Each way goes first as often as the other, since the second may find the prompt in the provider's cache.
      for (const way of round % 2 === 1 ? (["whole", "parts"] as const) : (["parts", "whole"] as const)) {
        const run = await explainOnce(options, saved, way, round);
        options.onRun?.(run);
        runs.push(run);
      }
    }
  });
  return runs;
}

async function explainOnce(
  options: ExplainBenchOptions,
  { name, store, spec, chunk, files }: SavedChunk,
  way: ExplainRun["way"],
  round: number,
): Promise<ExplainRun> {
  await rm(store.path(HARNESS_FILES.log), { force: true });
  const { depth } = await store.readConfig();
  const explainer = (await options.providersFor(store))("explainer");
  const input = { spec, depth, chunk, position: { index: 1, total: 1 }, files, nextChunk: undefined };
  const startedAt = Date.now();
  const explanation = await explainWithParts(explainer, input, options.signal, MIN_LINES[way]);
  const ms = Date.now() - startedAt;
  const addedLines = files.flatMap(({ patch }) => patch.split("\n").filter((line) => /^\+(?!\+\+ )/.test(line))).length;
  const usage = usageByRole(await store.readLog()).explainer;
  return { chunk: name, round, way, addedLines, ms, usage, explanation };
}
