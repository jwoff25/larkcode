import { resolve } from "node:path";
import type { ModelProvider } from "@stepwise/providers";
import type { AnswerKey, Chunk, ChunkSource, Config, Cursor, Plan, PlanChunk, Role } from "@stepwise/schema";
import { apiKeyEnvNames, CheckWorktree, scrubEnv } from "./checks.js";
import { type ChunkCodeEvent, type ChunkFileState, rewriteChunk } from "./chunk-code.js";
import { applyChunk, takeBackWrittenFiles } from "./chunk-files.js";
import { StepwiseError } from "./errors.js";
import { type ExplainedFile, explainPrompt } from "./explain.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { runRole } from "./roles.js";
import { HARNESS_DIR, HARNESS_FILES, HarnessStore } from "./store.js";

/** The project without LarkCode's own state, as a git pathspec relative to the project root. */
export const PROJECT_PATHSPEC: readonly string[] = [".", `:(exclude)${HARNESS_DIR}`];

/** The label of the checkpoint taken when a chunk is approved, such as `chunk-003`. */
export function chunkCheckpointLabel(chunkId: string): string {
  return `chunk-${chunkId}`;
}

/** Progress reported while a chunk is prepared, for a client to show. */
export type DeliveryEvent =
  | { type: "chunk-preparing"; chunk: PlanChunk; position: number; total: number; source: ChunkSource }
  | ChunkCodeEvent
  | { type: "chunk-explaining" }
  | { type: "chunk-skipped"; chunk: PlanChunk };

/** Options for `nextChunk`. */
export interface NextChunkOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: DeliveryEvent) => void;
}

/** The chunk waiting for the user's decision, with its place in the plan. */
export interface PresentedChunk {
  chunk: Chunk;
  planChunk: PlanChunk;
  /** 1-based position in the plan. */
  position: number;
  total: number;
  /** True when this call wrote the chunk; false when it was already waiting and is only shown again. */
  isNew: boolean;
  /** Chunks passed over on the way because the user had already written them. */
  skipped: PlanChunk[];
}

/** What `nextChunk` did: presented a chunk, or found every remaining chunk already written by the user. */
export type NextChunkResult = ({ done: false } & PresentedChunk) | { done: true; skipped: PlanChunk[] };

/**
 * Brings the session to AWAIT_DECISION with the current chunk applied to the working tree, and returns it.
 * At GENERATE_CHUNK it snapshots the project, takes the chunk's code from the answer key's stage (or, when the user
 * has changed the project since the plan was made, has the chunker rewrite it to fit and build-checks it), has the
 * explainer annotate it, saves `chunks/NNN/chunk.json` and writes the chunk's files. A chunk the user has already
 * written (marked `skipped` by a review, or one whose code the project already has) is skipped: it is checkpointed as
 * it is and the next one is prepared; after the last chunk the session is DONE. At PRESENT (an interrupted run) it
 * finishes writing the files. At AWAIT_DECISION it only returns the waiting chunk.
 * @throws StepwiseError at the wrong phase, when a model or check fails, or when the user changed one of the
 * chunk's files while it was being written (the session then goes back to GENERATE_CHUNK, and any of the chunk's
 * files already written are put back as they were).
 */
export async function nextChunk(projectRoot: string, options: NextChunkOptions): Promise<NextChunkResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  let cursor = await store.readCursor();
  requirePhase(cursor, ["GENERATE_CHUNK", "PRESENT", "AWAIT_DECISION"], "show the next chunk");
  let plan = await store.readPlan();
  const git = new GitHelper(root, { signal: options.signal });
  const skipped: PlanChunk[] = [];

  if (cursor.phase === "AWAIT_DECISION") {
    const { planChunk, index } = currentChunk(plan, cursor);
    const chunk = await store.readChunk(planChunk.id);
    return { done: false, chunk, planChunk, position: index + 1, total: plan.chunks.length, isNew: false, skipped };
  }

  let chunk: Chunk | undefined;
  while (cursor.phase === "GENERATE_CHUNK") {
    const { planChunk, index } = currentChunk(plan, cursor);
    chunk =
      planChunk.status === "skipped" ? undefined : await writeChunk({ root, store, git, plan, index, options, now });
    if (chunk) {
      await store.writeChunk(chunk);
      cursor = await moveTo(store, cursor, "PRESENT", { now });
      break;
    }
    options.onProgress?.({ type: "chunk-skipped", chunk: planChunk });
    ({ plan, cursor } = await skipChunk({ store, git, plan, cursor, index, now }));
    skipped.push(planChunk);
  }
  if (cursor.phase === "DONE") return { done: true, skipped };

  const { planChunk, index } = currentChunk(plan, cursor);
  chunk ??= await store.readChunk(planChunk.id);
  const conflict = await applyChunk(root, git, chunk);
  if (conflict !== undefined) {
    await takeBackWrittenFiles(root, git, chunk);
    await moveTo(store, cursor, "GENERATE_CHUNK", { now });
    throw new StepwiseError(
      `${conflict} changed while chunk ${planChunk.id} was being written, so LarkCode didn't overwrite it. ` +
        'Run "stepwise next" to write the chunk again on top of your change.',
    );
  }
  const presentedPlan = withStatus(plan, planChunk.id, "presented");
  await store.writePlan(presentedPlan);
  // QUIZ comes in a later milestone; until then a presented chunk goes straight to the decision.
  await moveTo(store, cursor, "AWAIT_DECISION", { now });
  return {
    done: false,
    chunk,
    planChunk: presentedPlan.chunks[index] ?? planChunk,
    position: index + 1,
    total: plan.chunks.length,
    isNew: true,
    skipped,
  };
}

/**
 * Passes over a chunk the user has already written: checkpoints the project as `chunk-NNN`, marks the chunk
 * `skipped` and moves to the next chunk, or to DONE.
 */
async function skipChunk(context: {
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  cursor: Cursor;
  index: number;
  now: () => Date;
}): Promise<{ plan: Plan; cursor: Cursor }> {
  const { store, git, cursor, index, now } = context;
  const planChunk = context.plan.chunks[index];
  if (!planChunk) throw new Error(`skipChunk: no chunk at index ${index}`);
  const checkpoint = await git.checkpoint(
    chunkCheckpointLabel(planChunk.id),
    `LarkCode: chunk ${planChunk.id} skipped (already written)`,
  );
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: planChunk.id });
  const plan = withStatus(context.plan, planChunk.id, "skipped");
  await store.writePlan(plan);
  const next = plan.chunks[index + 1];
  const moved = await moveTo(store, cursor, next ? "GENERATE_CHUNK" : "DONE", {
    now,
    chunkId: next ? next.id : null,
    approvedSha: checkpoint.sha,
  });
  return { plan, cursor: moved };
}

/** The plan entry the cursor points at. */
export function currentChunk(plan: Plan, cursor: Cursor): { planChunk: PlanChunk; index: number } {
  const index = plan.chunks.findIndex((c) => c.id === cursor.chunkId);
  const planChunk = plan.chunks[index];
  if (!planChunk) {
    throw new StepwiseError(
      `cursor.json points at chunk ${cursor.chunkId ?? "(none)"}, which isn't in plan.json. Fix .harness/cursor.json or re-run "stepwise plan".`,
    );
  }
  return { planChunk, index };
}

/** `plan` with one chunk's status changed. */
export function withStatus(plan: Plan, chunkId: string, status: PlanChunk["status"]): Plan {
  return { chunks: plan.chunks.map((c) => (c.id === chunkId ? { ...c, status } : c)) };
}

interface WriteChunkContext {
  root: string;
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  index: number;
  options: NextChunkOptions;
  now: () => Date;
}

/** Writes and explains chunk `index`; undefined when the project already has all of its code. */
async function writeChunk(context: WriteChunkContext): Promise<Chunk | undefined> {
  const { store, git, plan, index, options, now } = context;
  const onProgress = options.onProgress ?? (() => {});
  const planChunk = plan.chunks[index];
  if (!planChunk) throw new Error(`writeChunk: no chunk at index ${index}`);
  const [answerKey, config, spec] = await Promise.all([
    store.readAnswerKey(),
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
  ]);
  const { expectedSha, stageSha } = stageShas(answerKey, plan, index);

  const base = await git.checkpoint(
    `${chunkCheckpointLabel(planChunk.id)}-base`,
    `LarkCode: before chunk ${planChunk.id}`,
  );
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...base, chunkId: planChunk.id });
  const isOnPlan = !(await git.hasChanges(expectedSha, base.sha, PROJECT_PATHSPEC));
  const source: ChunkSource = isOnPlan ? "answer-key" : "regenerated";
  onProgress({ type: "chunk-preparing", chunk: planChunk, position: index + 1, total: plan.chunks.length, source });

  const appliedSha = isOnPlan
    ? await commitStageFiles(git, base, stageSha, planChunk)
    : await rewriteForUserChanges({ ...context, config, spec, base, expectedSha, stageSha, planChunk, onProgress });

  const files = await explainedFiles(git, base.sha, appliedSha);
  if (files.length === 0) return undefined;
  onProgress({ type: "chunk-explaining" });
  const nextPlanChunk = plan.chunks[index + 1];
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
    id: planChunk.id,
    baseSha: base.sha,
    appliedSha,
    source,
    changes: files.map((f) => ({ file: f.path, patch: f.patch })),
    summary: explanation.summary,
    annotations: explanation.annotations,
    whyNotes: explanation.whyNotes,
    next:
      nextPlanChunk === undefined || explanation.next === null
        ? null
        : { title: nextPlanChunk.title, ...explanation.next },
    verify: planChunk.verify,
  };
}

/** The answer-key commits before and after chunk `index`. */
function stageShas(answerKey: AnswerKey, plan: Plan, index: number): { expectedSha: string; stageSha: string } {
  const stage = answerKey.stages[index];
  const previous = index === 0 ? answerKey.baseSha : answerKey.stages[index - 1]?.sha;
  if (answerKey.stages.length !== plan.chunks.length || !stage || previous === undefined) {
    throw new StepwiseError(
      'answer-key.json and plan.json don\'t match (one stage per chunk is expected). Run "stepwise back" to the plan, then "stepwise plan --feedback <changes>" to rewrite it.',
    );
  }
  return { expectedSha: previous, stageSha: stage.sha };
}

/** The chunk as planned: its files from the answer key's stage, written over the base snapshot. */
async function commitStageFiles(git: GitHelper, base: Checkpoint, stageSha: string, chunk: PlanChunk): Promise<string> {
  const files = await Promise.all(
    chunk.files.map(async (path) => ({ path, content: await git.showFile(stageSha, path) })),
  );
  return git.commitFiles({ base: base.sha, files, message: `LarkCode: chunk ${chunk.id}` });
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

/** Each file that differs between the two commits, with its contents afterwards and its diff. */
async function explainedFiles(git: GitHelper, baseSha: string, appliedSha: string): Promise<ExplainedFile[]> {
  const paths = await git.changedFiles(baseSha, appliedSha, PROJECT_PATHSPEC);
  return Promise.all(
    paths.map(async (path) => ({
      path,
      content: await git.tryShowFile(appliedSha, path),
      patch: await git.diff(baseSha, appliedSha, [path]),
    })),
  );
}
