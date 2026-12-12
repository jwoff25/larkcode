import type { ModelProvider } from "@larkcode/providers";
import type { Budget, ChunkId, PlanChunk, PlanDiffEntry, ReplanProposal, Stage } from "@larkcode/schema";
import { type CheckWorktree, describeFailure } from "./checks.js";
import { type BudgetCheck, checkBudget, type OversizeChunk, oversizeWarning, withOverBudget } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import type { FileContent, GitHelper } from "./git.js";
import { MAX_REPLAN_ROUNDS, type NewEntry, planDiff, type ReplanOutput, replannedChunks } from "./replan-plan.js";
import { type ReplanPromptInput, replanPrompt } from "./replan-prompt.js";
import { runRole } from "./roles.js";

/** Progress reported while a re-plan is written and checked. */
export type ReplanEvent =
  | { type: "replan-writing"; round: number }
  | { type: "replan-checking"; chunkId: ChunkId; total: number }
  | { type: "replan-failed"; round: number; issues: string[] }
  /** No attempt fit the line budget, so LarkCode took the one closest to it; `message` says which chunks are over. */
  | { type: "replan-oversize"; chunks: OversizeChunk[]; message: string };

/** Where the re-plan's stages come from: the new base, and the old plan's chunks and stage commits. */
export interface ReplanStageContext {
  git: GitHelper;
  worktree: CheckWorktree;
  /** The approved checkpoint the new stages chain from. */
  baseSha: string;
  /** Every chunk after the trigger in the old plan. */
  remaining: readonly PlanChunk[];
  /** Each remaining chunk's stage commit in the old plan. */
  stageOf: ReadonlyMap<ChunkId, string>;
}

/** A re-plan's stages, checked: the remaining chunks as they will read, and the first stage that didn't build. */
export interface StagedReplan {
  chunks: PlanChunk[];
  stages: Stage[];
  failure: { chunkId: ChunkId; message: string } | undefined;
}

/**
 * Commits each entry of the re-plan as a stage chained from the base: a kept chunk writes its files as the old plan
 * had them after it (a skipped chunk writes nothing: the user's code stands), a new chunk writes its contents. Then
 * runs setup and the build on the stages in order, stopping at the first failure.
 */
export async function buildReplanStages(
  context: ReplanStageContext,
  output: ReplanOutput,
  onProgress?: (event: ReplanEvent) => void,
): Promise<StagedReplan> {
  const staged = await commitReplanStages(context, output);
  const failure = await checkReplanStages(context.worktree, staged, onProgress);
  return toStaged(context, output, staged, failure);
}

/** What `writeReplan` needs. */
export interface WriteReplanContext extends ReplanStageContext {
  chunker: ModelProvider;
  input: Omit<ReplanPromptInput, "problems">;
  onProgress?: (event: ReplanEvent) => void;
  signal?: AbortSignal;
}

/** A re-plan that passed its checks, with its plan diff. */
export interface WrittenReplan {
  output: ReplanOutput;
  staged: StagedReplan;
  diff: PlanDiffEntry[];
}

/**
 * Has the chunker regenerate the affected chunks, stages the result, checks new chunks against the line budget and
 * every stage against the build, and sends problems back, up to `MAX_REPLAN_ROUNDS`. The line budget is best effort:
 * when every attempt has new chunks over it, the attempt that builds and goes over by the fewest lines is kept, its
 * oversized chunks marked `overBudget`.
 * @throws LarkCodeError when the chunker fails or no re-plan builds after the last round.
 */
export async function writeReplan(context: WriteReplanContext): Promise<WrittenReplan> {
  const { chunker, input, signal } = context;
  const onProgress = context.onProgress ?? (() => {});
  const prompt = replanPrompt(input.shape);
  let problems: ReplanPromptInput["problems"];
  let closest: { value: ReplanOutput; staged: CommittedStage[]; sizes: BudgetCheck } | undefined;
  for (let round = 1; round <= MAX_REPLAN_ROUNDS; round++) {
    onProgress({ type: "replan-writing", round });
    const { value } = await runRole(chunker, prompt, { ...input, problems }, { signal });
    const staged = await commitReplanStages(context, value);
    const sizes = newChunkSizes(value, staged, input.budget);
    const issues = [...sizes.empty];
    // An oversized attempt is only worth building when it would beat the closest one so far.
    if (issues.length === 0 && (closest === undefined || sizes.excess < closest.sizes.excess)) {
      const failure = await checkReplanStages(context.worktree, staged, onProgress);
      if (failure !== undefined) issues.push(failure.message);
      else if (sizes.oversize.length === 0) return await written(context, value, staged, sizes);
      else closest = { value, staged, sizes };
    }
    issues.push(...sizes.oversize.map((o) => o.message));
    onProgress({ type: "replan-failed", round, issues });
    problems = { previous: value, issues };
  }
  if (closest !== undefined) {
    const { oversize } = closest.sizes;
    onProgress({ type: "replan-oversize", chunks: oversize, message: oversizeWarning(oversize) });
    return await written(context, closest.value, closest.staged, closest.sizes);
  }
  throw new LarkCodeError(
    `No re-plan passed LarkCode's checks after ${MAX_REPLAN_ROUNDS} attempts:\n${(problems?.issues ?? []).map((i) => `  - ${i}`).join("\n")}\n` +
      'Run "larkcode replan" to try again, or "larkcode back" to reopen the chunk you approved.',
  );
}

/** The new chunks' sizes against the budget; kept chunks were checked when first planned. */
function newChunkSizes(output: ReplanOutput, staged: readonly CommittedStage[], budget: Budget): BudgetCheck {
  const newOnes = output.chunks.flatMap((entry, i) => (entry.kind === "new" ? [{ entry, i }] : []));
  return checkBudget(
    newOnes.map(({ entry }) => entry),
    newOnes.map(({ i }) => staged[i]?.changedLines ?? 0),
    budget,
  );
}

async function written(
  context: WriteReplanContext,
  value: ReplanOutput,
  staged: readonly CommittedStage[],
  sizes: BudgetCheck,
): Promise<WrittenReplan> {
  const newEntries = value.chunks.flatMap((entry) => (entry.kind === "new" ? [entry] : []));
  const unchanged = await unchangedIds(context, newEntries);
  const overBudget = new Map(sizes.oversize.map((o) => [o.id, o.limit]));
  return {
    output: value,
    staged: toStaged(context, value, staged, undefined, overBudget),
    diff: planDiff(value, context.input.shape, unchanged),
  };
}

interface CommittedStage {
  chunkId: ChunkId;
  sha: string;
  changedLines: number;
}

async function commitReplanStages(context: ReplanStageContext, output: ReplanOutput): Promise<CommittedStage[]> {
  const { git, baseSha, remaining, stageOf } = context;
  const byId = new Map(remaining.map((c) => [c.id, c]));
  const staged: CommittedStage[] = [];
  let parent = baseSha;
  // Sequential: each stage is committed on top of the one before.
  for (const entry of output.chunks) {
    const files = entry.kind === "new" ? entry.contents : await keptFiles(git, byId.get(entry.id), stageOf);
    if (files === undefined) {
      staged.push({ chunkId: entry.id, sha: parent, changedLines: 0 });
      continue;
    }
    const sha = await git.commitFiles({ base: parent, files, message: `LarkCode: answer key after chunk ${entry.id}` });
    staged.push({ chunkId: entry.id, sha, changedLines: await git.changedLines(parent, sha) });
    parent = sha;
  }
  return staged;
}

/** A kept chunk's files as the old plan had them after it; undefined for a skipped chunk, which writes nothing. */
async function keptFiles(
  git: GitHelper,
  chunk: PlanChunk | undefined,
  stageOf: ReadonlyMap<ChunkId, string>,
): Promise<FileContent[] | undefined> {
  if (!chunk) throw new Error("keptFiles: the kept chunk isn't in the old plan");
  if (chunk.status === "skipped") return undefined;
  const stage = stageOf.get(chunk.id);
  if (stage === undefined) throw new Error(`keptFiles: chunk ${chunk.id} has no stage`);
  const files = await Promise.all(
    chunk.files.map(async (path) => {
      const content = await git.tryShowFile(stage, path);
      return content === undefined ? [] : [{ path, content }];
    }),
  );
  return files.flat();
}

async function checkReplanStages(
  worktree: CheckWorktree,
  staged: readonly CommittedStage[],
  onProgress?: (event: ReplanEvent) => void,
): Promise<StagedReplan["failure"]> {
  if (!worktree.hasCommand("build")) return undefined;
  for (const [i, stage] of staged.entries()) {
    onProgress?.({ type: "replan-checking", chunkId: stage.chunkId, total: staged.length });
    // Setup once, on the first stage; installed dependencies stay in the worktree for the rest.
    const outcome = await worktree.run(stage.sha, i === 0 ? ["setup", "build"] : ["build"]);
    if (!outcome.ok) {
      return {
        chunkId: stage.chunkId,
        message: `After chunk ${stage.chunkId} the project doesn't build. ${describeFailure(outcome)}`,
      };
    }
  }
  return undefined;
}

function toStaged(
  context: ReplanStageContext,
  output: ReplanOutput,
  staged: readonly CommittedStage[],
  failure: StagedReplan["failure"],
  overBudget: ReadonlyMap<ChunkId, number> = new Map(),
): StagedReplan {
  const build = context.worktree.hasCommand("build") ? "passed" : "skipped";
  const chunks = replannedChunks(
    output,
    context.remaining,
    staged.map((s) => s.changedLines),
  );
  return {
    chunks: chunks.map((chunk, i) =>
      output.chunks[i]?.kind === "new" ? withOverBudget(chunk, overBudget.get(chunk.id)) : chunk,
    ),
    stages: staged.map((s) => ({ chunkId: s.chunkId, sha: s.sha, changedLines: s.changedLines, build })),
    failure,
  };
}

/**
 * The new chunks that took a replaced chunk's id and came out exactly as before: same title, intent and files, and
 * the same contents as the old plan had after that chunk. They count as unchanged, not as drift.
 */
async function unchangedIds(context: ReplanStageContext, entries: readonly NewEntry[]): Promise<Set<ChunkId>> {
  const { git, remaining, stageOf } = context;
  const unchanged = new Set<ChunkId>();
  for (const entry of entries) {
    const old = remaining.find((c) => c.id === entry.id);
    const stage = stageOf.get(entry.id);
    if (!old || stage === undefined || !entry.replaces.includes(entry.id)) continue;
    const sameShape =
      old.title === entry.title &&
      old.intent === entry.intent &&
      [...old.files].sort().join("\n") === [...entry.files].sort().join("\n");
    if (!sameShape) continue;
    const contents = await Promise.all(
      entry.contents.map(async (f) => (await git.tryShowFile(stage, f.path)) === f.content),
    );
    if (contents.every(Boolean)) unchanged.add(entry.id);
  }
  return unchanged;
}

/** The re-planner's output that a stored proposal came from, so feedback can revise it. */
export async function outputFromProposal(
  git: GitHelper,
  proposal: ReplanProposal,
  remaining: readonly PlanChunk[],
): Promise<ReplanOutput> {
  const affected = new Set(proposal.affected);
  const oldIds = new Set(remaining.map((c) => c.id));
  const chunks = await Promise.all(
    proposal.chunks.map(async (chunk, i): Promise<ReplanOutput["chunks"][number]> => {
      if (oldIds.has(chunk.id) && !affected.has(chunk.id)) return { kind: "keep", id: chunk.id };
      const sha = proposal.stages[i]?.sha;
      if (sha === undefined) throw new Error(`outputFromProposal: no stage for chunk ${chunk.id}`);
      const entry = proposal.diff.find((d) => d.chunkId === chunk.id);
      return {
        kind: "new",
        id: chunk.id,
        replaces: affected.has(chunk.id) ? [chunk.id] : [],
        title: chunk.title,
        intent: chunk.intent,
        files: chunk.files,
        dependsOn: chunk.dependsOn,
        verify: chunk.verify,
        boilerplate: chunk.boilerplate,
        contents: await Promise.all(
          chunk.files.map(async (path) => ({ path, content: await git.showFile(sha, path) })),
        ),
        reason: entry?.reason ?? "Regenerated.",
      };
    }),
  );
  const reused = new Set(chunks.flatMap((c) => (c.kind === "new" ? c.replaces : [])));
  const removed = proposal.affected
    .filter((id) => !reused.has(id))
    .map((id) => ({ id, reason: proposal.diff.find((d) => d.chunkId === id)?.reason ?? "Removed." }));
  return { chunks, removed };
}
