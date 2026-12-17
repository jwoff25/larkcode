import type { ModelProvider } from "@larkcode/providers";
import {
  type AnswerKey,
  type Chunk,
  type ChunkSource,
  type Config,
  isJustInTime,
  type Plan,
  type PlanChunk,
  PREFETCH_REF_PREFIX,
  type Role,
} from "@larkcode/schema";
import { narrate } from "./activity.js";
import { type RejectedApproach, repeatsRejected, writeAlternative } from "./alternative.js";
import { logCheckRun } from "./call-log.js";
import { apiKeyEnvNames, CheckWorktree, scrubEnv } from "./checks.js";
import { type ChunkCodeEvent, type ChunkFileState, rewriteChunk } from "./chunk-code.js";
import { generateChunk } from "./chunk-generate.js";
import { chunkCheckpointLabel, nextDeliveredChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import { type ExplainedFile, explainPrompt } from "./explain.js";
import type { Checkpoint, GitHelper } from "./git.js";
import type { SessionOptions } from "./phases.js";
import { commitExplorer, commitSource, snapshotExplorer } from "./project-tools.js";
import { runRole } from "./roles.js";
import { renderSnapshot, snapshotAt } from "./snapshot.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";

/** Progress reported while a chunk is prepared, for a client to show. */
export type DeliveryEvent =
  | { type: "chunk-preparing"; chunk: PlanChunk; position: number; total: number; source: ChunkSource }
  | ChunkCodeEvent
  | { type: "chunk-explaining" }
  | { type: "chunk-skipped"; chunk: PlanChunk };

/** The models and environment writing a chunk needs. */
export interface ChunkWriterOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: DeliveryEvent) => void;
}

/** Everything `writeChunk` needs about the session. */
export interface WriteChunkContext {
  root: string;
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  index: number;
  options: ChunkWriterOptions;
  now: () => Date;
}

/**
 * Writes and explains chunk `index`, with the plan entry as it now reads; undefined when the project already has all
 * of its code. `how` is "planned" for the chunk as planned (written just in time against the project, or reused from
 * a matching prefetch, in a just-in-time plan; from the answer key, or rewritten to fit the user's changes, otherwise;
 * a different approach instead when that would repeat a rejected one), or "alternative" right after a rejection.
 */
export async function writeChunk(
  context: WriteChunkContext,
  how: "planned" | "alternative",
): Promise<{ chunk: Chunk; planChunk: PlanChunk } | undefined> {
  const { store, git, plan, index, options, now } = context;
  const onProgress = options.onProgress ?? (() => {});
  const plannedChunk = plan.chunks[index];
  if (!plannedChunk) throw new Error(`writeChunk: no chunk at index ${index}`);
  const [answerKey, config, spec] = await Promise.all([
    store.readAnswerKey(),
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
  ]);
  const stage = isJustInTime(answerKey) ? undefined : stageShas(answerKey, plan, index);

  const base = await git.checkpoint(
    `${chunkCheckpointLabel(plannedChunk.id)}-base`,
    `LarkCode: before chunk ${plannedChunk.id}`,
  );
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...base, chunkId: plannedChunk.id });
  const preparing = (source: ChunkSource) =>
    onProgress({
      type: "chunk-preparing",
      chunk: plannedChunk,
      position: index + 1,
      total: plan.chunks.length,
      source,
    });

  let source: ChunkSource = "alternative";
  let planChunk = plannedChunk;
  let appliedSha: string | undefined;
  let prefetched: Chunk | undefined;
  if (how === "planned") {
    let sha: string;
    if (stage === undefined) {
      source = "generated";
      preparing(source);
      prefetched = await takePrefetch(store, git, { base, planChunk });
      if (prefetched !== undefined)
        narrate("I'd already written and checked this chunk while you were on the last one, so it's ready now.");
      sha =
        prefetched?.appliedSha ??
        (await generateForPlan({ ...context, config, spec, baseSha: base.sha, planChunk, onProgress }));
    } else {
      const isOnPlan = !(await git.hasChanges(stage.expectedSha, base.sha, PROJECT_PATHSPEC));
      source = isOnPlan ? "answer-key" : "regenerated";
      preparing(source);
      sha = isOnPlan
        ? await commitStageFiles(git, { base, ...stage, chunk: planChunk })
        : await rewriteForUserChanges({ ...context, config, spec, base, ...stage, planChunk, onProgress });
    }
    if (!(await git.hasChanges(base.sha, sha, PROJECT_PATHSPEC))) return undefined;
    // After a rejection and a step back, the planned code may be the very approach the user turned down.
    if (!(await repeatsRejected(git, sha, planChunk.attempts, planChunk.files))) appliedSha = sha;
    else {
      narrate("The planned code for this chunk is the approach you turned down, so I'm writing a different one.");
      source = "alternative";
      prefetched = undefined;
    }
  }
  if (appliedSha === undefined) {
    if (how === "alternative") preparing(source);
    ({ appliedSha, planChunk } = await alternativeForChunk({
      ...context,
      config,
      spec,
      base,
      stageSha: stage?.stageSha,
      planChunk,
      onProgress,
    }));
  }

  const files = await explainedFiles(git, base.sha, appliedSha);
  const changes = files.map((f) => ({ file: f.path, patch: f.patch }));
  if (prefetched !== undefined) {
    return { chunk: { ...prefetched, baseSha: base.sha, appliedSha, source, changes }, planChunk };
  }
  onProgress({ type: "chunk-explaining" });
  const explanation = await explainChunk({ ...context, spec, config, planChunk, files });
  return {
    chunk: {
      id: planChunk.id,
      baseSha: base.sha,
      appliedSha,
      source,
      changes,
      ...explanation,
      verify: planChunk.verify,
    },
    planChunk,
  };
}

/** What the explainer says about a chunk: everything in `Chunk` that isn't its code or where it came from. */
export type ChunkExplanation = Pick<Chunk, "summary" | "annotations" | "whyNotes" | "unitTests" | "next">;

/** Has the explainer annotate a chunk's changed files. */
export async function explainChunk(
  context: Pick<WriteChunkContext, "plan" | "index" | "options"> & {
    spec: string;
    config: Config;
    planChunk: PlanChunk;
    files: ExplainedFile[];
  },
): Promise<ChunkExplanation> {
  const { plan, index, options, spec, config, planChunk, files } = context;
  const nextPlanChunk = nextDeliveredChunk(plan, index);
  const { value: explanation } = await runRole(
    options.providerFor("explainer"),
    explainPrompt(files, nextPlanChunk !== undefined),
    {
      spec,
      depth: config.depth,
      chunk: planChunk,
      position: { index: index + 1, total: plan.chunks.length },
      files,
      nextChunk: nextPlanChunk,
    },
    { signal: options.signal },
  );
  return {
    summary: explanation.summary,
    annotations: explanation.annotations,
    whyNotes: explanation.whyNotes,
    unitTests: explanation.unitTests,
    next:
      nextPlanChunk === undefined || explanation.next === null
        ? null
        : { title: nextPlanChunk.title, ...explanation.next },
  };
}

/**
 * The prefetched chunk for `planChunk`, moved onto `base`, when one was written on exactly this project (`base` has
 * the same files as the prefetch's base) from exactly this plan entry; undefined otherwise. The prefetch is used up
 * either way.
 */
async function takePrefetch(
  store: HarnessStore,
  git: GitHelper,
  target: { base: Checkpoint; planChunk: PlanChunk },
): Promise<Chunk | undefined> {
  const { base, planChunk } = target;
  const prefetch = await store.tryReadPrefetch(planChunk.id);
  if (prefetch === undefined) return undefined;
  await store.removePrefetch(planChunk.id);
  await git.deleteRefs(`${PREFETCH_REF_PREFIX}${planChunk.id}`);
  const isSameEntry = JSON.stringify(prefetch.planChunk) === JSON.stringify(planChunk);
  if (!isSameEntry || (await git.hasChanges(prefetch.baseSha, base.sha, PROJECT_PATHSPEC))) return undefined;
  const { baseSha, appliedSha } = prefetch.chunk;
  const paths = await git.changedFiles(baseSha, appliedSha, PROJECT_PATHSPEC);
  const files = await Promise.all(paths.map(async (path) => ({ path, content: await git.showFile(appliedSha, path) })));
  const moved = await git.commitFiles({ base: base.sha, files, message: `LarkCode: chunk ${planChunk.id}` });
  return { ...prefetch.chunk, baseSha: base.sha, appliedSha: moved };
}

/** Writes a just-in-time chunk on `baseSha` from its plan entry, checked in a temporary worktree. */
export async function generateForPlan(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    baseSha: string;
    planChunk: PlanChunk;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<string> {
  const { store, git, plan, index, options, config, spec, baseSha, planChunk, onProgress } = context;
  const [conventions, lld, snapshot, files] = await Promise.all([
    store.readText(HARNESS_FILES.conventions),
    store.readLld(),
    snapshotAt(git, baseSha),
    Promise.all(planChunk.files.map(async (path) => ({ path, content: await git.tryShowFile(baseSha, path) }))),
  ]);
  const laterChunks = plan.chunks.slice(index + 1).filter((c) => c.status === "pending" || c.status === "partial");
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
  });
  try {
    return await generateChunk({
      chunker: options.providerFor("chunker"),
      git,
      worktree,
      baseSha,
      input: {
        spec,
        lld,
        conventions,
        chunk: planChunk,
        position: { index: index + 1, total: plan.chunks.length },
        laterChunks,
        project: renderSnapshot(snapshot),
        files,
        checks: config.checks,
        budget: config.budget,
      },
      explorer: snapshotExplorer((paths) => commitSource(git, baseSha, paths), snapshot),
      existingPaths: await git.listFilesAt(baseSha),
      onProgress,
      signal: options.signal,
    });
  } finally {
    await worktree.dispose();
  }
}

/** The answer-key commits before and after chunk `index`. */
function stageShas(answerKey: AnswerKey, plan: Plan, index: number): { expectedSha: string; stageSha: string } {
  const stage = answerKey.stages[index];
  const previous = index === 0 ? answerKey.baseSha : answerKey.stages[index - 1]?.sha;
  if (answerKey.stages.length !== plan.chunks.length || !stage || previous === undefined) {
    throw new LarkCodeError(
      'answer-key.json and plan.json don\'t match (one stage per chunk is expected). Run "larkcode back" to the plan, then "larkcode plan --feedback <changes>" to rewrite it.',
    );
  }
  return { expectedSha: previous, stageSha: stage.sha };
}

/**
 * The chunk as planned: its files from the answer key's stage, written over the base snapshot. The files are the plan
 * entry's plus every file the stage changes, so an entry an alternative rewrote (after a rejection and a step back)
 * still gets the planned code, which `writeChunk` then recognises as the rejected approach.
 */
async function commitStageFiles(
  git: GitHelper,
  shas: { base: Checkpoint; expectedSha: string; stageSha: string; chunk: PlanChunk },
): Promise<string> {
  const { base, expectedSha, stageSha, chunk } = shas;
  const staged = await git.changedFiles(expectedSha, stageSha, PROJECT_PATHSPEC);
  const files = await Promise.all(
    [...new Set([...chunk.files, ...staged])].map(async (path) => {
      const content = await git.tryShowFile(stageSha, path);
      return content === undefined ? [] : [{ path, content }];
    }),
  );
  return git.commitFiles({ base: base.sha, files: files.flat(), message: `LarkCode: chunk ${chunk.id}` });
}

async function rewriteForUserChanges(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    base: Checkpoint;
    expectedSha: string;
    stageSha: string;
    planChunk: PlanChunk;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<string> {
  const { store, git, options, config, spec, base, expectedSha, stageSha, planChunk, onProgress } = context;
  const [conventions, departures, files] = await Promise.all([
    store.readText(HARNESS_FILES.conventions),
    git.diff(expectedSha, base.sha, PROJECT_PATHSPEC),
    Promise.all(
      planChunk.files.map(
        async (path): Promise<ChunkFileState> => ({
          path,
          current: await git.tryShowFile(base.sha, path),
          planned: await git.tryShowFile(stageSha, path),
        }),
      ),
    ),
  ]);
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
  });
  try {
    return await rewriteChunk({
      chunker: options.providerFor("chunker"),
      git,
      worktree,
      baseSha: base.sha,
      input: { spec, conventions, chunk: planChunk, files, departures, budget: config.budget },
      onProgress,
      signal: options.signal,
    });
  } finally {
    await worktree.dispose();
  }
}

/** Has the chunker write a different approach to a chunk the user rejected, build-checked on the base snapshot. */
async function alternativeForChunk(
  context: WriteChunkContext & {
    config: Config;
    spec: string;
    base: Checkpoint;
    /** The answer key's stage for the chunk; undefined in a just-in-time plan, which has no planned code. */
    stageSha: string | undefined;
    planChunk: PlanChunk;
    onProgress: (event: DeliveryEvent) => void;
  },
): Promise<{ appliedSha: string; planChunk: PlanChunk }> {
  const { store, git, plan, index, options, config, spec, base, stageSha, planChunk, onProgress } = context;
  const [conventions, rejected, files] = await Promise.all([
    store.readText(HARNESS_FILES.conventions),
    Promise.all(
      planChunk.attempts.map(
        async (attempt): Promise<RejectedApproach> => ({
          attempt,
          patch:
            attempt.sha === undefined ? undefined : await git.diff(`${attempt.sha}^`, attempt.sha, PROJECT_PATHSPEC),
        }),
      ),
    ),
    Promise.all(
      planChunk.files.map(
        async (path): Promise<ChunkFileState> => ({
          path,
          current: await git.tryShowFile(base.sha, path),
          planned: stageSha === undefined ? undefined : await git.tryShowFile(stageSha, path),
        }),
      ),
    ),
  ]);
  const laterChunks = plan.chunks.slice(index + 1).filter((c) => c.status === "pending" || c.status === "partial");
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
  });
  try {
    return await writeAlternative({
      chunker: options.providerFor("chunker"),
      git,
      worktree,
      baseSha: base.sha,
      input: { spec, conventions, chunk: planChunk, rejected, files, laterChunks, budget: config.budget },
      explorer: await commitExplorer(git, base.sha),
      onProgress,
      signal: options.signal,
    });
  } finally {
    await worktree.dispose();
  }
}

/** Each file that differs between the two commits, with its contents afterwards and its diff. */
export async function explainedFiles(git: GitHelper, baseSha: string, appliedSha: string): Promise<ExplainedFile[]> {
  const paths = await git.changedFiles(baseSha, appliedSha, PROJECT_PATHSPEC);
  return Promise.all(
    paths.map(async (path) => ({
      path,
      content: await git.tryShowFile(appliedSha, path),
      patch: await git.diff(baseSha, appliedSha, [path]),
    })),
  );
}
