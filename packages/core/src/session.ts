import { resolve } from "node:path";
import type { Checks, PlanChunk, Review } from "@stepwise/schema";
import { approveChunk, type ChunkApproval, finishReview } from "./approval.js";
import { StepwiseError } from "./errors.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { leaveQuiz } from "./quiz.js";
import { approveReplan } from "./replan.js";
import type { ReconcileOptions } from "./review-items.js";
import { HarnessStore } from "./store.js";

/** The label of the checkpoint taken when the spec is approved; the answer key builds on it. */
export const SPEC_CHECKPOINT_LABEL = "spec";

/** What `approve` approved. */
export type ApproveResult =
  | { approved: "spec"; checkpoint: Checkpoint; checks: Checks | undefined }
  | { approved: "plan"; chunkCount: number; firstChunk: PlanChunk }
  | ({ approved: "chunk" } & ChunkApproval)
  | { approved: "replan"; nextChunk: PlanChunk | undefined }
  | { approved: "review-pending"; chunkId: string; review: Review };

/** Options for `approve`. Approving a chunk the user has edited reviews the edits, which needs the models. */
export interface ApproveOptions extends SessionOptions {
  reconcile?: Omit<ReconcileOptions, keyof SessionOptions>;
}

/**
 * Approves whatever the session is waiting on. At SPEC_REVIEW it takes the `spec` checkpoint (the base the answer
 * key builds on) and moves to ANSWER_KEY. At PLAN_REVIEW it moves to GENERATE_CHUNK at the first chunk. At
 * QUIZ it skips the quiz (refused when quizzes are gated) and approves the chunk as at AWAIT_DECISION. At
 * AWAIT_DECISION it approves the presented chunk, first reviewing the user's edits if there are any (see
 * `approveChunk`); when the review needs the user, nothing is approved yet and the session waits at RECONCILE. At
 * RECONCILE it finishes the review and approves the chunk (see `finishReview`). At REPLAN_REVIEW it takes the proposed
 * re-plan and moves to the first chunk after the one that changed direction.
 * @throws StepwiseError when the session isn't waiting for an approval, or the review still needs the user.
 */
export async function approve(projectRoot: string, options: ApproveOptions = {}): Promise<ApproveResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  let cursor = await store.readCursor();
  requirePhase(
    cursor,
    ["SPEC_REVIEW", "PLAN_REVIEW", "QUIZ", "AWAIT_DECISION", "RECONCILE", "REPLAN_REVIEW"],
    "approve anything",
  );
  const git = new GitHelper(root, { signal: options.signal });

  if (cursor.phase === "REPLAN_REVIEW") {
    return { approved: "replan", nextChunk: await approveReplan(store, cursor, { git, now }) };
  }
  if (cursor.phase === "RECONCILE") return { approved: "chunk", ...(await finishReview(store, cursor, { git, now })) };
  // Approving at QUIZ skips the quiz, which only an optional (or already passed) quiz allows.
  if (cursor.phase === "QUIZ") cursor = await leaveQuiz(store, cursor, { now });
  if (cursor.phase === "AWAIT_DECISION") {
    const reconcile = options.reconcile && { ...options.reconcile, now, signal: options.signal };
    const outcome = await approveChunk(store, cursor, { git, now, reconcile });
    if (outcome.outcome === "review-pending") {
      return { approved: "review-pending", chunkId: outcome.chunkId, review: outcome.review };
    }
    const { outcome: _approved, ...approval } = outcome;
    return { approved: "chunk", ...approval };
  }

  if (cursor.phase === "SPEC_REVIEW") {
    const config = await store.readConfig();
    const checkpoint = await git.checkpoint(SPEC_CHECKPOINT_LABEL, "LarkCode: spec approved");
    await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: null });
    await moveTo(store, cursor, "ANSWER_KEY", { now, approvedSha: checkpoint.sha });
    return { approved: "spec", checkpoint, checks: config.checks };
  }

  const plan = await store.readPlan();
  const firstChunk = plan.chunks[0];
  if (!firstChunk) throw new StepwiseError('The plan has no chunks. Run "stepwise plan --feedback <changes>".');
  await moveTo(store, cursor, "GENERATE_CHUNK", { now, chunkId: firstChunk.id });
  return { approved: "plan", chunkCount: plan.chunks.length, firstChunk };
}
