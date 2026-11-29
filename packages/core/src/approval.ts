import type { Cursor, PlanChunk, Review } from "@stepwise/schema";
import { chunkCheckpointLabel, currentChunk, PROJECT_PATHSPEC, withStatus } from "./delivery.js";
import { StepwiseError } from "./errors.js";
import type { Checkpoint, GitHelper } from "./git.js";
import { moveTo } from "./phases.js";
import { reviewEdits } from "./reconcile.js";
import type { ReconcileOptions } from "./review-items.js";
import { pendingItems, withConventions, withDecisions, withEarlyWork } from "./review-outcome.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";

/** What approving a chunk did. */
export interface ChunkApproval {
  chunkId: string;
  checkpoint: Checkpoint;
  /** True when the user changed the project after the chunk was presented; the checkpoint keeps their changes. */
  hasEdits: boolean;
  /** The review of the user's edits, when there were any. */
  review: Review | undefined;
  /** The chunk the session moved to, or undefined when that was the last one and the session is DONE. */
  nextChunk: PlanChunk | undefined;
}

/** The outcome of asking to approve a chunk: approved, or waiting at RECONCILE for the user to settle the review. */
export type ChunkApprovalOutcome =
  | ({ outcome: "approved" } & ChunkApproval)
  | { outcome: "review-pending"; chunkId: string; review: Review };

/**
 * Approves the chunk at AWAIT_DECISION. Without edits it takes the `chunk-NNN` checkpoint, marks the chunk approved
 * and moves to the next chunk's GENERATE_CHUNK, or to DONE after the last one. With edits (they always win) it moves
 * to RECONCILE and reviews them first (see `reviewEdits`); when nothing in the review needs the user, it finishes the
 * approval straight away, otherwise the session waits at RECONCILE.
 * @throws StepwiseError when a model fails while reviewing edits; the session is then back at AWAIT_DECISION.
 */
export async function approveChunk(
  store: HarnessStore,
  cursor: Cursor,
  options: { git: GitHelper; now: () => Date; reconcile: ReconcileOptions | undefined },
): Promise<ChunkApprovalOutcome> {
  const { git, now } = options;
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const checkpoint = await takeApprovalCheckpoint(store, git, planChunk.id, now);
  const hasEdits = await git.hasChanges(chunk.appliedSha, checkpoint.sha, PROJECT_PATHSPEC);
  if (!hasEdits)
    return { outcome: "approved", ...(await finishApproval(store, cursor, { checkpoint, now, review: undefined })) };

  if (!options.reconcile) throw new Error("approveChunk: the chunk has edits, so reviewing them needs models");
  const reconciling = await moveTo(store, cursor, "RECONCILE", { now });
  let review: Review;
  try {
    review = await reviewEdits({
      store,
      git,
      plan,
      index,
      chunk,
      editsSha: checkpoint.sha,
      reconcile: options.reconcile,
    });
  } catch (err) {
    // Without a saved review there is nothing to settle at RECONCILE (and an older review.json may be stale), so
    // go back to the chunk's decision: the user can simply approve again.
    await moveTo(store, reconciling, "AWAIT_DECISION", { now });
    throw err;
  }
  if (pendingItems(review).length > 0) return { outcome: "review-pending", chunkId: planChunk.id, review };
  return { outcome: "approved", ...(await finishReview(store, reconciling, { git, now })) };
}

/**
 * Finishes the review at RECONCILE once nothing in it needs the user: records conventions in `conventions.md` and
 * direction changes in the spec's decisions log, marks later chunks the user already did, then approves the chunk
 * with a fresh checkpoint (accepted fixes and completions included).
 * @throws StepwiseError listing what still needs an answer or a decision.
 */
export async function finishReview(
  store: HarnessStore,
  cursor: Cursor,
  options: { git: GitHelper; now: () => Date },
): Promise<ChunkApproval> {
  const { git, now } = options;
  const plan = await store.readPlan();
  const { planChunk } = currentChunk(plan, cursor);
  const review = await store.readReview(planChunk.id);
  const pending = pendingItems(review);
  if (pending.length > 0) {
    const list = pending
      .map(
        ({ number, item }) =>
          `  ${number}. ${item.summary} (${item.category === "ambiguous" ? "needs an answer" : "accept or reject"})`,
      )
      .join("\n");
    throw new StepwiseError(
      `The review of your edits to chunk ${planChunk.id} still needs you:\n${list}\n` +
        'See it with "stepwise review", then answer with "stepwise review answer <n> <kind>" or decide with "stepwise review accept|reject <n>".',
    );
  }
  const conventions = review.items.flatMap((item) => (item.category === "style" ? [item.convention] : []));
  const specChanges = review.items.flatMap((item) => (item.category === "direction-change" ? [item.specChange] : []));
  const [conventionsText, spec] = await Promise.all([
    store.readText(HARNESS_FILES.conventions),
    store.readText(HARNESS_FILES.spec),
  ]);
  await Promise.all([
    store.writeText(HARNESS_FILES.conventions, withConventions(conventionsText, conventions)),
    store.writeText(HARNESS_FILES.spec, withDecisions(spec, planChunk.id, specChanges)),
    store.writePlan(withEarlyWork(plan, review.items)),
  ]);
  const checkpoint = await takeApprovalCheckpoint(store, git, planChunk.id, now);
  return finishApproval(store, cursor, { checkpoint, now, review });
}

async function takeApprovalCheckpoint(
  store: HarnessStore,
  git: GitHelper,
  chunkId: string,
  now: () => Date,
): Promise<Checkpoint> {
  const checkpoint = await git.checkpoint(chunkCheckpointLabel(chunkId), `LarkCode: chunk ${chunkId} approved`);
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId });
  return checkpoint;
}

/** Marks the current chunk approved and moves to the next chunk still to do, or to DONE. */
async function finishApproval(
  store: HarnessStore,
  cursor: Cursor,
  options: { checkpoint: Checkpoint; now: () => Date; review: Review | undefined },
): Promise<ChunkApproval> {
  const { checkpoint, now, review } = options;
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  await store.writePlan(withStatus(plan, planChunk.id, "approved"));
  const next = plan.chunks[index + 1];
  await moveTo(store, cursor, next ? "GENERATE_CHUNK" : "DONE", {
    now,
    chunkId: next ? next.id : null,
    approvedSha: checkpoint.sha,
  });
  return { chunkId: planChunk.id, checkpoint, hasEdits: review !== undefined, review, nextChunk: next };
}
