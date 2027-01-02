import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import {
  ANSWER_KEY_REF,
  ANSWER_KEY_STAGE_REF_PREFIX,
  type AnswerKey,
  type ChunkId,
  type Cursor,
  type PlanChunk,
  type PlanDiffEntry,
  type Replan,
  type ReplanProposal,
  type Role,
} from "@larkcode/schema";
import { logCheckRun } from "./call-log.js";
import { apiKeyEnvNames, CheckWorktree, scrubEnv } from "./checks.js";
import { currentChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { commitExplorer } from "./project-tools.js";
import { assertNotReadOnly } from "./read-only.js";
import { affectedChunkIds, driftOf, isOpen, type ReplanOutput, type ReplanShape } from "./replan-plan.js";
import {
  buildReplanStages,
  outputFromProposal,
  type ReplanEvent,
  type StagedReplan,
  writeReplan,
} from "./replan-write.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** Options for `replan`. */
export interface ReplanOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with. Anything that looks like a credential is removed first. */
  env: Readonly<Record<string, string | undefined>>;
  /** Required at REPLAN_REVIEW: what the user wants changed in the proposed re-plan. */
  feedback?: string;
  onProgress?: (event: ReplanEvent) => void;
  /** Called once the phase allows the step, before any work, so a client can say what is happening. */
  onStart?: () => void;
}

/** What `replan` did: proposed a plan diff for the user, or found no chunk to change and moved on. */
export type ReplanResult =
  | { outcome: "proposed"; replan: Replan; proposal: ReplanProposal }
  | { outcome: "no-change"; replan: Replan; nextChunk: PlanChunk | undefined };

/** What a re-plan needs to know about the change, recorded when the triggering chunk is approved. */
export interface ReplanRequest {
  chunkId: ChunkId;
  triggers: Replan["triggers"];
  reasons: string[];
  baseSha: string;
}

/** Saves a re-plan request in `replan.json`, for `replan` to pick up at REPLAN. */
export async function requestReplan(store: HarnessStore, request: ReplanRequest): Promise<void> {
  await store.writeReplan({ ...request, status: "requested", proposal: null });
}

/**
 * The minimal re-plan (PLAN.md section 5). At REPLAN, finds the chunks after the approved one that the change
 * affects: ones still to do that change a file where the project departs from the plan, or depend on the changed
 * chunk or on an affected one. With none, the remaining chunks are re-staged on the new code without a model and,
 * once they build, the session moves on (if a kept chunk doesn't build, it counts as affected). Otherwise the
 * chunker regenerates only the affected chunks, the new stages are checked (budget, build), and the plan diff waits
 * at REPLAN_REVIEW. At REPLAN_REVIEW it redoes the proposal from `feedback`.
 * @throws LarkCodeError at the wrong phase, when a model fails, or when no re-plan passes after the last attempt.
 */
export async function replan(projectRoot: string, options: ReplanOptions): Promise<ReplanResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "re-plan");
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["REPLAN", "REPLAN_REVIEW"], "re-plan");
  if (cursor.phase === "REPLAN_REVIEW" && options.feedback === undefined) {
    throw new LarkCodeError(
      t`The re-plan is already proposed. Pass --feedback to change it, or run "larkcode approve" or "larkcode reject".`,
    );
  }
  if (cursor.phase === "REPLAN" && options.feedback !== undefined) {
    throw new LarkCodeError(
      t`There is no re-plan to give feedback on yet. Run "larkcode replan" without --feedback first.`,
    );
  }
  options.onStart?.();
  const request = await store.readReplan();
  const plan = await store.readPlan();
  const { planChunk: trigger, index } = currentChunk(plan, cursor);
  const [answerKey, config, spec, conventions] = await Promise.all([
    store.readAnswerKey(),
    store.readConfig(),
    store.readText(HARNESS_FILES.spec),
    store.readText(HARNESS_FILES.conventions),
  ]);
  const oldStage = answerKey.stages[index];
  if (!oldStage || answerKey.stages.length !== plan.chunks.length) {
    throw new LarkCodeError(t`answer-key.json and plan.json don't match (one stage per chunk is expected).`);
  }
  const git = new GitHelper(root, { signal: options.signal });
  const changedFiles = await git.changedFiles(oldStage.sha, request.baseSha, PROJECT_PATHSPEC);
  const done = plan.chunks.slice(0, index + 1);
  const remaining = plan.chunks.slice(index + 1);
  const stageOf = new Map(remaining.map((c, i) => [c.id, answerKey.stages[index + 1 + i]?.sha ?? oldStage.sha]));
  const worktree = new CheckWorktree(git, {
    checks: config.checks,
    env: scrubEnv(options.env, apiKeyEnvNames(config)),
    signal: options.signal,
    cache: options.checkCache,
    onRun: logCheckRun(store),
  });
  const hasPassingTests = answerKey.checks.test !== "failed";
  const context = { git, worktree, baseSha: request.baseSha, hasPassingTests, remaining, stageOf };

  try {
    const previous = request.proposal;
    let affected = previous?.affected ?? affectedChunkIds(remaining, { triggerId: trigger.id, changedFiles });
    if (previous === null && affected.length === 0) {
      const keepAll: ReplanOutput = { chunks: remaining.map((c) => ({ kind: "keep", id: c.id })), removed: [] };
      const staged = await buildReplanStages(context, keepAll, options.onProgress);
      if (staged.failure === undefined) {
        const proposal = await toProposal(git, { answerKey, changedFiles, affected, staged, diff: [] });
        const applied = await applyReplan(store, cursor, { git, now, replan: { ...request, proposal } });
        return { outcome: "no-change", replan: applied.replan, nextChunk: applied.nextChunk };
      }
      const failing = remaining.find((c) => c.id === staged.failure?.chunkId);
      if (!failing || !isOpen(failing)) {
        // Nothing the re-planner may change broke the build, so leave the plan as it was: later chunks are
        // rewritten to fit the user's code as they come.
        const declined = { ...request, status: "declined" as const };
        await store.writeReplan(declined);
        await store.appendLog({
          ts: now().toISOString(),
          type: "replan",
          chunkId: trigger.id,
          outcome: "no-change",
          drift: driftOf([], 0),
        });
        const nextChunk = remaining[0];
        await moveTo(store, cursor, nextChunk ? "GENERATE_CHUNK" : "DONE", { now, chunkId: nextChunk?.id ?? null });
        return { outcome: "no-change", replan: declined, nextChunk };
      }
      affected = affectedChunkIds(remaining, { triggerId: trigger.id, changedFiles, seeds: [failing.id] });
    }

    const shape: ReplanShape = { done, remaining, affected };
    const revision =
      previous && options.feedback !== undefined
        ? { previous: await outputFromProposal(git, previous, remaining), feedback: options.feedback }
        : undefined;
    const current = await Promise.all(
      [...new Set([...changedFiles, ...remaining.filter((c) => affected.includes(c.id)).flatMap((c) => c.files)])].map(
        async (path) => ({ path, content: await git.tryShowFile(request.baseSha, path) }),
      ),
    );
    const planned = await Promise.all(
      remaining
        .filter((c) => affected.includes(c.id))
        .map(async (c) => ({ chunkId: c.id, files: await plannedFiles(git, c, stageOf) })),
    );
    const written = await writeReplan({
      ...context,
      chunker: options.providerFor("chunker"),
      input: {
        spec,
        conventions,
        trigger,
        reasons: request.reasons,
        departures: await git.diff(oldStage.sha, request.baseSha, PROJECT_PATHSPEC),
        shape,
        planned,
        current,
        budget: config.budget,
        revision,
      },
      explorer: await commitExplorer(git, request.baseSha),
      onProgress: options.onProgress,
      signal: options.signal,
    });
    const proposal = await toProposal(git, {
      answerKey,
      changedFiles,
      affected,
      staged: written.staged,
      diff: written.diff,
    });
    const proposed: Replan = { ...request, status: "proposed", proposal };
    await store.writeReplan(proposed);
    if (cursor.phase === "REPLAN") await moveTo(store, cursor, "REPLAN_REVIEW", { now });
    return { outcome: "proposed", replan: proposed, proposal };
  } finally {
    await worktree.dispose();
  }
}

/** Approves the re-plan waiting at REPLAN_REVIEW: see `applyReplan`. Returns the chunk the session moved to. */
export async function approveReplan(
  store: HarnessStore,
  cursor: Cursor,
  options: { git: GitHelper; now: () => Date },
): Promise<PlanChunk | undefined> {
  const replan = await store.readReplan();
  if (replan.status !== "proposed" || replan.proposal === null) {
    throw new LarkCodeError(t`There is no proposed re-plan to approve. Run "larkcode replan".`);
  }
  return (await applyReplan(store, cursor, { ...options, replan: { ...replan, proposal: replan.proposal } })).nextChunk;
}

/**
 * Declines the re-plan waiting at REPLAN_REVIEW: the old plan stays (later chunks are rewritten to fit the user's code
 * as they come), and the session moves to the chunk after the trigger, or to DONE. Returns that chunk.
 */
export async function declineReplan(
  store: HarnessStore,
  cursor: Cursor,
  options: { now: () => Date },
): Promise<PlanChunk | undefined> {
  const { now } = options;
  const [replan, plan] = await Promise.all([store.readReplan(), store.readPlan()]);
  const { index } = currentChunk(plan, cursor);
  await store.writeReplan({ ...replan, status: "declined" });
  await store.appendLog({
    ts: now().toISOString(),
    type: "replan",
    chunkId: replan.chunkId,
    outcome: "declined",
    drift: driftOf([], 0),
  });
  const next = plan.chunks[index + 1];
  await moveTo(store, cursor, next ? "GENERATE_CHUNK" : "DONE", { now, chunkId: next?.id ?? null });
  return next;
}

/**
 * Takes a re-plan: the chunks after the trigger become the proposal's, the answer key's stages after the trigger are
 * the new ones (the trigger's own stage becomes the approved checkpoint, so the next chunk sees the project as
 * planned), the refs follow, the drift is logged, and the session moves to the first new chunk, or to DONE.
 */
async function applyReplan(
  store: HarnessStore,
  cursor: Cursor,
  options: { git: GitHelper; now: () => Date; replan: Replan & { proposal: ReplanProposal } },
): Promise<{ replan: Replan; nextChunk: PlanChunk | undefined }> {
  const { git, now, replan } = options;
  const { proposal } = replan;
  const [plan, answerKey] = await Promise.all([store.readPlan(), store.readAnswerKey()]);
  const { index } = currentChunk(plan, cursor);
  const triggerStage = answerKey.stages[index];
  if (!triggerStage) throw new Error(`applyReplan: no stage for chunk ${replan.chunkId}`);
  const stages = [...answerKey.stages.slice(0, index), { ...triggerStage, sha: replan.baseSha }, ...proposal.stages];
  const finalSha = stages.at(-1)?.sha ?? replan.baseSha;
  const files = [...new Set([...answerKey.files, ...proposal.chunks.flatMap((c) => c.files)])].sort();
  const updated: AnswerKey = { ...answerKey, sha: finalSha, files, stages };
  await git.deleteRefs(ANSWER_KEY_STAGE_REF_PREFIX);
  for (const stage of stages) await git.updateRef(`${ANSWER_KEY_STAGE_REF_PREFIX}${stage.chunkId}`, stage.sha);
  await git.updateRef(ANSWER_KEY_REF, finalSha);
  const approved: Replan = { ...replan, status: "approved" };
  await Promise.all([
    store.writePlan({ chunks: [...plan.chunks.slice(0, index + 1), ...proposal.chunks] }),
    store.writeAnswerKey(updated),
    store.writeReplan(approved),
  ]);
  await store.appendLog({
    ts: now().toISOString(),
    type: "replan",
    chunkId: replan.chunkId,
    outcome: proposal.diff.some((d) => d.kind !== "unchanged") ? "approved" : "no-change",
    drift: proposal.drift,
  });
  const nextChunk = proposal.chunks[0];
  await moveTo(store, cursor, nextChunk ? "GENERATE_CHUNK" : "DONE", { now, chunkId: nextChunk?.id ?? null });
  return { replan: approved, nextChunk };
}

async function toProposal(
  git: GitHelper,
  parts: {
    answerKey: AnswerKey;
    changedFiles: string[];
    affected: ChunkId[];
    staged: StagedReplan;
    diff: PlanDiffEntry[];
  },
): Promise<ReplanProposal> {
  const { answerKey, changedFiles, affected, staged, diff } = parts;
  const finalSha = staged.stages.at(-1)?.sha;
  const answerKeyLines = finalSha === undefined ? 0 : await git.changedLines(answerKey.sha, finalSha, PROJECT_PATHSPEC);
  return {
    previousAnswerKeySha: answerKey.sha,
    changedFiles,
    affected,
    chunks: staged.chunks,
    stages: staged.stages,
    diff,
    drift: driftOf(diff, answerKeyLines),
  };
}

/** A chunk's files as the old plan had them after it. */
async function plannedFiles(
  git: GitHelper,
  chunk: PlanChunk,
  stageOf: ReadonlyMap<ChunkId, string>,
): Promise<{ path: string; content: string }[]> {
  const stage = stageOf.get(chunk.id);
  if (stage === undefined) throw new Error(`plannedFiles: chunk ${chunk.id} has no stage`);
  return Promise.all(chunk.files.map(async (path) => ({ path, content: await git.showFile(stage, path) })));
}
