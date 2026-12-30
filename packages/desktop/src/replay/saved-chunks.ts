import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { changedFiles, type ExplainedFile, GitHelper, HARNESS_FILES, HarnessStore, runCommand } from "@larkcode/core";
import type { PlanChunk } from "@larkcode/schema";
import { z } from "zod";
import { type BenchOptions, benchTasks, setUpTask } from "./bench.js";

// The chunks `runBench` wrote before, each set up again in a project of its own, so one step that follows the writing
// can be measured without writing them again.

/** Where saved chunks are and what they are set up with. */
export interface SavedChunksOptions extends Pick<BenchOptions, "benchDir" | "models" | "workDir"> {
  /** Folders of results, as `pnpm bench` saves them. */
  resultDirs: readonly string[];
}

/** A chunk written before, committed in a copy of its task's project. */
export interface SavedChunk {
  /** Its folder among the results: task, round and start. */
  name: string;
  taskDir: string;
  root: string;
  git: GitHelper;
  store: HarnessStore;
  baseSha: string;
  sha: string;
  spec: string;
  chunk: PlanChunk;
  files: ExplainedFile[];
}

const SummarySchema = z.object({ task: z.string() });

/** Calls `use` for every chunk in `resultDirs`, `atOnce` at a time. Chunks of tasks that are gone are left out. */
export async function forEachSavedChunk(
  options: SavedChunksOptions,
  atOnce: number,
  use: (chunk: SavedChunk) => Promise<void>,
): Promise<void> {
  const known = new Set(await benchTasks(options.benchDir));
  const waiting: { name: string; task: string; patchFile: string; root: string }[] = [];
  for (const dir of options.resultDirs) {
    for (const name of (await readdir(dir)).sort()) {
      const { task } = SummarySchema.parse(JSON.parse(await readFile(join(dir, name, "summary.json"), "utf8")));
      const root = join(options.workDir, "tasks", `${waiting.length}-${name}`);
      if (known.has(task)) waiting.push({ name, task, patchFile: join(dir, name, "chunk.patch"), root });
    }
  }
  const work = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      await use(await setUpChunk(options, next));
    }
  };
  await Promise.all(Array.from({ length: atOnce }, work));
}

async function setUpChunk(
  { benchDir, models }: SavedChunksOptions,
  { name, task, patchFile, root }: { name: string; task: string; patchFile: string; root: string },
): Promise<SavedChunk> {
  const taskDir = join(benchDir, task);
  await setUpTask(taskDir, root, models);
  const git = new GitHelper(root);
  const { baseSha, sha } = await commitPatch(git, patchFile);
  const store = new HarnessStore(root);
  const [spec, plan] = await Promise.all([store.readText(HARNESS_FILES.spec), store.readPlan()]);
  const [chunk] = plan.chunks;
  if (!chunk) throw new Error(`${task} has no chunk`);
  return { name, taskDir, root, git, store, baseSha, sha, spec, chunk, files: await changedFiles(git, baseSha, sha) };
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
