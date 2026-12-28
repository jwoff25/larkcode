import type { ModelProvider } from "@larkcode/providers";
import type { Budget, CheckStatus, ChunkId, PlanChunk, Stage } from "@larkcode/schema";
import {
  type CheckStep,
  type CheckWorktree,
  failureSummary,
  isEnvironmentFailure,
  newTestFailure,
  runChecks,
  smokeProblem,
  smokeSteps,
} from "./checks.js";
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
import type { ChunkLines, GitHelper } from "./git.js";
import type { ProjectExplorer } from "./project-tools.js";
import { runRole } from "./roles.js";

/** Progress reported while the plan is written and checked. */
export type PlanEvent =
  | { type: "plan-writing"; round: number }
  | { type: "plan-checking"; chunkId: ChunkId; title: string; total: number }
  | { type: "plan-failed"; round: number; issues: string[] }
  /** The kept attempt has chunks over the line budget; `message` says which, for the user. */
  | { type: "plan-oversize"; chunks: OversizeChunk[]; message: string }
  /** No attempt built all the way, so LarkCode kept the one that got furthest; `chunkId` is where it stopped. */
  | { type: "plan-unchecked"; chunkId: ChunkId; message: string };

/** What `writePlan` needs. */
export interface WritePlanContext {
  chunker: ModelProvider;
  git: GitHelper;
  worktree: CheckWorktree;
  baseSha: string;
  /** False when the answer key already fails its own tests: no split of it can pass them, so stages only build. */
  hasPassingTests?: boolean;
  input: Omit<ChunkPlanPromptInput, "problems">;
  /** Lets the chunker look at project files the request leaves out. */
  explorer?: ProjectExplorer;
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
 * chunker, up to `MAX_PLAN_ROUNDS`. Checks never stop the plan being written: the line budget never costs a round
 * (oversized chunks are marked `overBudget`), a build that fails because of the environment (a missing tool,
 * uninstalled dependencies) isn't retried, and when no attempt builds all the way the one that builds furthest is
 * kept, its stages from the failure on marked `failed` / `unchecked` and reported with a `plan-unchecked` event.
 * @throws LarkCodeError when the chunker fails, or every attempt has a chunk that changes nothing.
 */
export async function writePlan(context: WritePlanContext): Promise<CheckedPlan> {
  const { chunker, git, worktree, baseSha, input, explorer, onProgress, signal } = context;
  const answerKeyPaths = input.answerKey.map((f) => f.path);
  const answerKey = new Map(input.answerKey.map((f) => [f.path, f.content]));
  const prompt = chunkPlanPrompt(answerKeyPaths);
  let problems: ChunkPlanPromptInput["problems"];
  let failures: string[] = [];
  /** The attempt that built furthest, kept if none builds all the way. */
  let furthest:
    | { chunks: PlannedChunk[]; staged: StagedChunk[]; sizes: BudgetCheck; failure: StageFailure }
    | undefined;

  for (let round = 1; round <= MAX_PLAN_ROUNDS; round++) {
    onProgress({ type: "plan-writing", round });
    const { value } = await runRole(chunker, prompt, { ...input, problems }, { signal, explorer });
    const staged = await commitStages(git, baseSha, value.chunks, answerKey);
    const sizes = checkBudget(
      value.chunks,
      staged.map((s) => s.lines),
      input.budget,
    );
    const issues = [...sizes.empty];
    if (issues.length === 0) {
      const failure = await buildStages(context, value.chunks, staged, onProgress);
      if (failure === undefined) {
        warnOversize(sizes, onProgress);
        return toCheckedPlan(value.chunks, staged, worktree.hasCommand("build"), input.budget);
      }
      if (furthest === undefined || failure.index > furthest.failure.index) {
        furthest = { chunks: value.chunks, staged, sizes, failure };
      }
      // Different code can't install a missing tool, so another round would only fail the same way.
      if (failure.isEnvironment) break;
      issues.push(failure.message);
    }
    // Only real problems are reported; sizes just ride along as feedback for the retry.
    onProgress({ type: "plan-failed", round, issues });
    failures = issues;
    problems = { previous: value, issues: [...issues, ...sizes.oversize.map((o) => o.message)] };
  }
  if (furthest !== undefined) {
    const { chunks, staged, sizes, failure } = furthest;
    onProgress({
      type: "plan-unchecked",
      chunkId: chunkIdAt(failure.index),
      message: uncheckedWarning(failure, chunks),
    });
    warnOversize(sizes, onProgress);
    return toCheckedPlan(chunks, staged, true, input.budget, failure.index);
  }
  throw new LarkCodeError(
    `No plan passed LarkCode's checks after ${MAX_PLAN_ROUNDS} attempts:\n${failures.map((i) => `  - ${i}`).join("\n")}\n` +
      `Run "larkcode plan" to try again.`,
  );
}

function warnOversize(sizes: BudgetCheck, onProgress: (event: PlanEvent) => void): void {
  if (sizes.oversize.length === 0) return;
  onProgress({ type: "plan-oversize", chunks: sizes.oversize, message: oversizeWarning(sizes.oversize) });
}

/** What to tell the user when the kept plan doesn't build all the way. */
function uncheckedWarning(failure: StageFailure, chunks: readonly PlannedChunk[]): string {
  const name = `"${chunks[failure.index]?.title ?? chunkIdAt(failure.index)}"`;
  if (failure.isEnvironment) {
    return (
      `LarkCode couldn't run the checks from ${name} on (${failure.summary}). That looks like the ` +
      `environment rather than the code, so the plan is written without it. Check the "checks" commands in Settings.`
    );
  }
  return (
    `After ${name} the project still didn't pass its checks (${failure.summary}). The plan is written anyway; ` +
    `chunks from there on are unchecked, so expect to fix the build when you get there.`
  );
}

interface StagedChunk {
  sha: string;
  lines: ChunkLines;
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
    staged.push({ sha, lines: await git.chunkLines(parent, sha) });
    parent = sha;
  }
  return staged;
}

/** The first stage that failed its smoke test. */
interface StageFailure {
  index: number;
  /** For the chunker: the whole failure, with the build output. */
  message: string;
  /** For the user: one line. */
  summary: string;
  isEnvironment: boolean;
}

/**
 * Smoke-tests every stage in order, as a programmer would after writing each chunk: the build, plus the tests once the
 * project has any. Returns the first failure, if any, leaving out tests that already failed at `baseSha`.
 */
async function buildStages(
  { git, worktree, baseSha, hasPassingTests = true }: WritePlanContext,
  chunks: readonly PlannedChunk[],
  staged: readonly { sha: string }[],
  onProgress: (event: PlanEvent) => void,
): Promise<StageFailure | undefined> {
  if (!worktree.hasCommand("build") && !worktree.hasCommand("test")) return undefined;
  for (const [i, stage] of staged.entries()) {
    const chunkId = chunkIdAt(i);
    onProgress({ type: "plan-checking", chunkId, title: chunks[i]?.title ?? chunkId, total: chunks.length });
    const steps: CheckStep[] = hasPassingTests ? smokeSteps(await git.listFilesAt(stage.sha)) : ["build"];
    const outcome = await runChecks(worktree, stage.sha, steps);
    const failure = outcome.ok
      ? undefined
      : await newTestFailure(worktree, { sha: baseSha, files: await git.listFilesAt(baseSha) }, outcome);
    if (!outcome.ok && failure !== undefined) {
      return {
        index: i,
        message: `After chunk ${chunkId} ${smokeProblem(outcome)}. ${failure}`,
        summary: failureSummary(outcome),
        isEnvironment: isEnvironmentFailure(outcome),
      };
    }
  }
  return undefined;
}

function toCheckedPlan(
  chunks: readonly PlannedChunk[],
  staged: readonly StagedChunk[],
  hasBuild: boolean,
  budget: Budget,
  failedAt = Number.POSITIVE_INFINITY,
): CheckedPlan {
  const build = (i: number): CheckStatus =>
    !hasBuild ? "skipped" : i < failedAt ? "passed" : i === failedAt ? "failed" : "unchecked";
  const sizes = checkBudget(
    chunks,
    staged.map((s) => s.lines),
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
          estLines: staged[i]?.lines.total ?? 0,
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
      changedLines: stage.lines.total,
      build: build(i),
    })),
  };
}
