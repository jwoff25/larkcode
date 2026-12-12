import type { ModelProvider } from "@larkcode/providers";
import type { Budget, CheckStatus, ChunkId, PlanChunk, Stage } from "@larkcode/schema";
import { type CheckWorktree, describeFailure } from "./checks.js";
import {
  type BudgetCheck,
  type ChunkPlanPromptInput,
  checkBudget,
  chunkContents,
  chunkIdAt,
  chunkPlanPrompt,
  MAX_PLAN_ROUNDS,
  type OversizeChunk,
  oversizeWarning,
  type PlannedChunk,
  withOverBudget,
} from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import type { GitHelper } from "./git.js";
import { runRole } from "./roles.js";

/** Progress reported while the plan is written and checked. */
export type PlanEvent =
  | { type: "plan-writing"; round: number }
  | { type: "plan-checking"; chunkId: ChunkId; total: number }
  | { type: "plan-failed"; round: number; issues: string[] }
  /** No attempt fit the line budget, so LarkCode took the one closest to it; `message` says which chunks are over. */
  | { type: "plan-oversize"; chunks: OversizeChunk[]; message: string };

/** What `writePlan` needs. */
export interface WritePlanContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  baseSha: string;
  input: Omit<ChunkPlanPromptInput, "problems">;
  onProgress: (event: PlanEvent) => void;
  signal?: AbortSignal;
}

/** A checked plan and the stage commit for each of its chunks. */
export interface CheckedPlan {
  chunks: PlanChunk[];
  stages: Stage[];
}

/**
 * Has the chunker split the answer key into chunks, commits each chunk's result as a stage (chained from
 * `baseSha`), checks every stage against the line budget and the build command, and sends problems back to the
 * chunker, up to `MAX_PLAN_ROUNDS`. The line budget is best effort: when every attempt has chunks over it, the
 * attempt that builds and goes over by the fewest lines is kept, its oversized chunks marked `overBudget`.
 * @throws LarkCodeError when the chunker fails or no plan builds after the last round.
 */
export async function writePlan(context: WritePlanContext): Promise<CheckedPlan> {
  const { chunker, git, worktree, baseSha, input, onProgress, signal } = context;
  const answerKeyPaths = input.answerKey.map((f) => f.path);
  const answerKey = new Map(input.answerKey.map((f) => [f.path, f.content]));
  const prompt = chunkPlanPrompt(answerKeyPaths);
  let problems: ChunkPlanPromptInput["problems"];
  let closest: { chunks: PlannedChunk[]; staged: StagedChunk[]; sizes: BudgetCheck } | undefined;

  for (let round = 1; round <= MAX_PLAN_ROUNDS; round++) {
    onProgress({ type: "plan-writing", round });
    const { value } = await runRole(chunker, prompt, { ...input, problems }, { signal });
    const staged = await commitStages(git, baseSha, value.chunks, answerKey);
    const sizes = checkBudget(
      value.chunks,
      staged.map((s) => s.changedLines),
      input.budget,
    );
    const issues = [...sizes.empty];
    // An oversized attempt is only worth building when it would beat the closest one so far.
    if (issues.length === 0 && (closest === undefined || sizes.excess < closest.sizes.excess)) {
      const failure = await buildStages(worktree, value.chunks, staged, onProgress);
      if (failure !== undefined) issues.push(failure);
      else if (sizes.oversize.length === 0)
        return toCheckedPlan(value.chunks, staged, worktree.hasCommand("build"), input.budget);
      else closest = { chunks: value.chunks, staged, sizes };
    }
    issues.push(...sizes.oversize.map((o) => o.message));
    onProgress({ type: "plan-failed", round, issues });
    problems = { previous: value, issues };
  }
  if (closest !== undefined) {
    const { oversize } = closest.sizes;
    onProgress({ type: "plan-oversize", chunks: oversize, message: oversizeWarning(oversize) });
    return toCheckedPlan(closest.chunks, closest.staged, worktree.hasCommand("build"), input.budget);
  }
  throw new LarkCodeError(
    `No plan passed LarkCode's checks after ${MAX_PLAN_ROUNDS} attempts:\n${(problems?.issues ?? []).map((i) => `  - ${i}`).join("\n")}\n` +
      `Run "larkcode plan" to try again.`,
  );
}

interface StagedChunk {
  sha: string;
  changedLines: number;
}

async function commitStages(
  git: GitHelper,
  baseSha: string,
  chunks: readonly PlannedChunk[],
  answerKey: ReadonlyMap<string, string>,
): Promise<StagedChunk[]> {
  const staged: StagedChunk[] = [];
  let parent = baseSha;
  // Sequential: each stage is committed on top of the one before.
  for (const [i, files] of chunkContents(chunks, answerKey).entries()) {
    const sha = await git.commitFiles({
      base: parent,
      files,
      message: `LarkCode: answer key after chunk ${chunkIdAt(i)}`,
    });
    staged.push({ sha, changedLines: await git.changedLines(parent, sha) });
    parent = sha;
  }
  return staged;
}

/** Runs the build on every stage in order; returns a description of the first failure, if any. */
async function buildStages(
  worktree: CheckWorktree,
  chunks: readonly PlannedChunk[],
  staged: readonly { sha: string }[],
  onProgress: (event: PlanEvent) => void,
): Promise<string | undefined> {
  if (!worktree.hasCommand("build")) return undefined;
  for (const [i, stage] of staged.entries()) {
    const chunkId = chunkIdAt(i);
    onProgress({ type: "plan-checking", chunkId, total: chunks.length });
    const outcome = await worktree.run(stage.sha, ["build"]);
    if (!outcome.ok) return `After chunk ${chunkId} the project doesn't build. ${describeFailure(outcome)}`;
  }
  return undefined;
}

function toCheckedPlan(
  chunks: readonly PlannedChunk[],
  staged: readonly StagedChunk[],
  hasBuild: boolean,
  budget: Budget,
): CheckedPlan {
  const build: CheckStatus = hasBuild ? "passed" : "skipped";
  const sizes = checkBudget(
    chunks,
    staged.map((s) => s.changedLines),
    budget,
  );
  const overBudget = new Map(sizes.oversize.map((o) => [o.id, o.limit]));
  return {
    chunks: chunks.map((chunk, i) =>
      withOverBudget(
        {
          id: chunk.id,
          title: chunk.title,
          intent: chunk.intent,
          files: chunk.files,
          estLines: staged[i]?.changedLines ?? 0,
          dependsOn: chunk.dependsOn,
          verify: chunk.verify,
          status: "pending",
          attempts: [],
          boilerplate: chunk.boilerplate,
        },
        overBudget.get(chunk.id),
      ),
    ),
    stages: staged.map((stage, i) => ({
      chunkId: chunkIdAt(i),
      sha: stage.sha,
      changedLines: stage.changedLines,
      build,
    })),
  };
}
