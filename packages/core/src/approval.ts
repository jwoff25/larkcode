import { t } from "@larkcode/i18n";
import { type Chunk, type Cursor, isJustInTime, type PlanChunk, type Review } from "@larkcode/schema";
import { narrate, trackActivity } from "./activity.js";
import { type ChunkCommitResult, commitApprovedChunk } from "./chunk-commits.js";
import { approvalRef, chunkCheckpointLabel, currentChunk, withStatus } from "./chunk-state.js";
import { conversationLanguage } from "./document-language.js";
import { errorMessage, LarkCodeError } from "./errors.js";
import { saveFileSummaries } from "./file-summaries.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { dropKeptAfter, keptChunksAfter } from "./kept-chunks.js";
import { saveChunkNotes } from "./margin-notes.js";
import { moveTo } from "./phases.js";
import { reviewEdits } from "./reconcile.js";
import { requestReplan } from "./replan.js";
import type { ReconcileOptions } from "./review-items.js";
import { pendingItems, replanReasons, withConventions, withDecisions, withEarlyWork } from "./review-outcome.js";
import { withoutReviewSkips } from "./rewind.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";
import { hasUserEdits } from "./user-edits.js";

/** What approving a chunk did. */
export interface ChunkApproval {
  chunkId: string;
  checkpoint: Checkpoint;
  /** True when the user changed the project after the chunk was presented; the checkpoint keeps their changes. */
  hasEdits: boolean;
  /**
   * True when the user had approved the chunk before going back to it and moved on without changing it: nothing was
   * approved again, committed or noted.
   */
  wasApproved: boolean;
  /** The review of the user's edits, when there were any. */
  review: Review | undefined;
  /** The next chunk in the plan, or undefined when that was the last one and the session is DONE. */
  nextChunk: PlanChunk | undefined;
  /**
   * True when the approval changed direction (a direction change in the edits, or an alternative to a rejected
   * chunk) and later chunks remain: the session is at REPLAN, and `replan` updates the rest of the plan.
   */
  replanning: boolean;
  /** Set when the chunk's explanations couldn't be kept as margin notes (the approval itself is saved). */
  notesWarning?: string;
  /** The chunk's commit on the user's branch (see `commitApprovedChunk`). */
  commit: ChunkCommitResult;
  /** Set when the chunk couldn't be committed (the approval itself is saved). */
  commitWarning?: string;
}

/** The outcome of asking to approve a chunk: approved, or waiting at RECONCILE for the user to settle the review. */
export type ChunkApprovalOutcome =
  | ({ outcome: "approved" } & ChunkApproval)
  | { outcome: "review-pending"; chunkId: string; review: Review };

/**
 * Approves the chunk at AWAIT_DECISION. Without edits it takes the `chunk-NNN` checkpoint, marks the chunk approved
 * and moves to the next chunk's GENERATE_CHUNK, or to DONE after the last one. A chunk the user approved before going
 * back to it only moves on when they haven't changed it since (see `moveOnFromApproved`). Edits drop the chunks kept
 * after it (see `back`), so they are written again and, if they were approved, approved again. With edits (they always win) it moves
 * to RECONCILE and reviews them first (see `reviewEdits`); when nothing in the review needs the user, it finishes the
 * approval straight away, otherwise the session waits at RECONCILE.
 * @throws LarkCodeError when a model fails while reviewing edits; the session is then back at AWAIT_DECISION.
 */
export async function approveChunk(
  store: HarnessStore,
  cursor: Cursor,
  options: { git: GitHelper; now: () => Date; reconcile: ReconcileOptions | undefined },
): Promise<ChunkApprovalOutcome> {
  const { git, now } = options;
  let plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  // A chunk approved before (the user went back to look at it) is compared with the project as they approved it.
  const approvedSha = planChunk.status === "approved" ? await git.resolveRef(approvalRef(planChunk.id)) : undefined;
  const checkpoint = await takeApprovalCheckpoint(store, git, planChunk.id, now);
  const hasEdits = await trackActivity(t`Looking for your edits to the chunk`, () =>
    hasUserEdits(git, approvedSha ?? chunk.appliedSha, checkpoint.sha),
  );
  if (!hasEdits && approvedSha !== undefined) {
    narrate(t`You'd already approved this chunk and haven't changed it, so I'm moving on.`);
    return { outcome: "approved", ...(await moveOnFromApproved(store, cursor, { checkpoint, now })) };
  }
  if (!hasEdits) {
    narrate(t`You didn't change the chunk's code, so I'm approving it as it is.`);
    return {
      outcome: "approved",
      ...(await finishApproval(store, cursor, { checkpoint, now, review: undefined, chunk })),
    };
  }
  // The project changed, so chunks kept from before (see `back`) were written on other code: they are written again,
  // and any the user had approved need approving again.
  const kept = await keptChunksAfter(store, plan, index);
  await dropKeptAfter(store, git, plan, index);
  const reapprove = kept.filter((k) => k.isApproved).length;
  if (reapprove > 0) narrate(invalidatedNote(reapprove));
  if (approvedSha !== undefined) {
    // The approval no longer stands, so neither do the chunks its review found the user had already written.
    plan = await withoutReviewSkips(store, plan, planChunk.id);
    await store.writePlan(plan);
  }

  if (!options.reconcile) throw new Error("approveChunk: the chunk has edits, so reviewing them needs models");
  // The review is saved before the session moves to RECONCILE, so RECONCILE always has one to settle: if the review
  // fails, or the app is closed or crashes while the models work, the session is still at the chunk's decision and
  // the user can simply approve again.
  const review = await reviewEdits({
    store,
    git,
    plan,
    index,
    chunk,
    editsSha: checkpoint.sha,
    reconcile: options.reconcile,
  });
  const reconciling = await moveTo(store, cursor, "RECONCILE", { now });
  if (pendingItems(review).length > 0) return { outcome: "review-pending", chunkId: planChunk.id, review };
  return { outcome: "approved", ...(await finishReview(store, reconciling, { git, now })) };
}

/**
 * Finishes the review at RECONCILE once nothing in it needs the user: records conventions in `conventions.md` and
 * direction changes in the spec's decisions log, marks later chunks the user already did, then approves the chunk
 * with a fresh checkpoint (accepted fixes and completions included).
 * @throws LarkCodeError listing what still needs an answer or a decision.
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
          `  ${number}. ${item.summary} (${item.category === "ambiguous" ? t`needs an answer` : t`accept or reject`})`,
      )
      .join("\n");
    throw new LarkCodeError(
      t`The review of your edits to "${planChunk.title}" still needs you:\n${list}\nSee it with "larkcode review", then answer with "larkcode review answer <n> <kind>" or decide with "larkcode review accept|reject <n>".`,
    );
  }
  const conventions = review.items.flatMap((item) => (item.category === "style" ? [item.convention] : []));
  const specChanges = review.items.flatMap((item) => (item.category === "direction-change" ? [item.specChange] : []));
  const [conventionsText, spec, config] = await Promise.all([
    store.readText(HARNESS_FILES.conventions),
    store.readText(HARNESS_FILES.spec),
    store.readConfig(),
  ]);
  await Promise.all([
    store.writeText(HARNESS_FILES.conventions, withConventions(conventionsText, conventions)),
    store.writeText(
      HARNESS_FILES.spec,
      withDecisions(spec, planChunk.title, specChanges, conversationLanguage(config)),
    ),
    store.writePlan(withEarlyWork(plan, review.items)),
  ]);
  const checkpoint = await takeApprovalCheckpoint(store, git, planChunk.id, now);
  return finishApproval(store, cursor, { checkpoint, now, review, chunk: await store.readChunk(planChunk.id) });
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

/**
 * Marks the current chunk approved and moves to the next chunk, or to DONE. An approved alternative is recorded in the
 * spec's decisions log. When the approval changed direction and later chunks remain, the session moves to REPLAN
 * instead, with the change saved for `replan`.
 */
async function finishApproval(
  store: HarnessStore,
  cursor: Cursor,
  options: { checkpoint: Checkpoint; now: () => Date; review: Review | undefined; chunk: Chunk },
): Promise<ChunkApproval> {
  const { checkpoint, now, review, chunk } = options;
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const change = replanReasons(planChunk, chunk, review);
  // A just-in-time plan has no planned code to re-plan: each later chunk is written against the code as it now is,
  // so every change of direction goes in the spec's decisions log, which the chunker reads, instead.
  const justInTime = isJustInTime(await store.readAnswerKey());
  const decisions = change.filter((c) => justInTime || c.trigger === "alternative").map((c) => c.reason);
  if (decisions.length > 0) {
    const [spec, config] = await Promise.all([store.readText(HARNESS_FILES.spec), store.readConfig()]);
    const logged = withDecisions(spec, planChunk.title, decisions, conversationLanguage(config));
    await store.writeText(HARNESS_FILES.spec, logged);
  }
  await store.writePlan(withStatus(plan, planChunk.id, "approved"));
  const next = plan.chunks[index + 1];
  const replanning = next !== undefined && change.length > 0 && !justInTime;
  if (replanning) {
    await requestReplan(store, {
      chunkId: planChunk.id,
      triggers: [...new Set(change.map((c) => c.trigger))],
      reasons: change.map((c) => c.reason),
      baseSha: checkpoint.sha,
    });
  }
  await moveTo(store, cursor, replanning ? "REPLAN" : next ? "GENERATE_CHUNK" : "DONE", {
    now,
    chunkId: replanning ? planChunk.id : (next?.id ?? null),
    approvedSha: checkpoint.sha,
  });
  const commit = await trackActivity(t`Committing the chunk to your branch`, () =>
    commitChunk(store, { cursor, checkpoint, planChunk }),
  );
  const notesWarning = await trackActivity(t`Keeping the chunk's explanations as margin notes`, () =>
    keepChunkNotes(store, chunk, now),
  );
  return {
    chunkId: planChunk.id,
    checkpoint,
    hasEdits: review !== undefined,
    wasApproved: false,
    review,
    nextChunk: next,
    replanning,
    ...(notesWarning === undefined ? {} : { notesWarning }),
    commit: commit.result,
    ...(commit.warning === undefined ? {} : { commitWarning: commit.warning }),
  };
}

/** Tells the user that changing a chunk undid the approval of `count` later chunks. */
function invalidatedNote(count: number): string {
  const them = count === 1 ? "it" : "them";
  return t`You changed this chunk, so ${count === 1 ? t`the approved chunk` : t`the ${count} approved chunks`} after it ${count === 1 ? t`no longer stands` : t`no longer stand`}: I'll write ${them} again on top of your change, and you'll approve ${them} again.`;
}

/**
 * Moves on from a chunk the user had approved before going back to it, and hasn't changed since: the approval, its
 * commit and its notes stand, so only the session moves, to the next chunk or DONE.
 */
async function moveOnFromApproved(
  store: HarnessStore,
  cursor: Cursor,
  options: { checkpoint: Checkpoint; now: () => Date },
): Promise<ChunkApproval> {
  const { checkpoint, now } = options;
  const plan = await store.readPlan();
  const { planChunk, index } = currentChunk(plan, cursor);
  const next = plan.chunks[index + 1];
  await moveTo(store, cursor, next ? "GENERATE_CHUNK" : "DONE", {
    now,
    chunkId: next?.id ?? null,
    approvedSha: checkpoint.sha,
  });
  return {
    chunkId: planChunk.id,
    checkpoint,
    hasEdits: false,
    wasApproved: true,
    review: undefined,
    nextChunk: next,
    replanning: false,
    commit: { outcome: "unchanged" },
  };
}

/**
 * Commits the approved chunk on the user's branch, from the last approval's checkpoint to this one, so each chunk is
 * its own commit to look at or revert. Like margin notes, the commit is a convenience on top of the saved approval, so
 * a failure comes back as a warning to show.
 */
async function commitChunk(
  store: HarnessStore,
  options: { cursor: Cursor; checkpoint: Checkpoint; planChunk: PlanChunk },
): Promise<{ result: ChunkCommitResult; warning?: string }> {
  const { cursor, checkpoint, planChunk } = options;
  if (cursor.approvedSha === null) return { result: { outcome: "skipped", reason: t`no checkpoint before the chunk` } };
  try {
    const result = await commitApprovedChunk(new GitHelper(store.projectRoot), {
      fromSha: cursor.approvedSha,
      toSha: checkpoint.sha,
      chunkId: planChunk.id,
      title: planChunk.title,
    });
    if (result.outcome !== "skipped") return { result };
    return { result, warning: t`Didn't commit "${planChunk.title}" to your branch: ${result.reason}.` };
  } catch (err) {
    const reason = errorMessage(err);
    return {
      result: { outcome: "skipped", reason },
      warning: t`Couldn't commit "${planChunk.title}" to your branch: ${reason}`,
    };
  }
}

/**
 * Saves the approved chunk's explanations as margin notes, and its file summaries, so the code browser keeps showing
 * them after the chunk is done. They are a convenience: the approval is already saved, so a failure comes back as a warning to show.
 */
async function keepChunkNotes(store: HarnessStore, chunk: Chunk, now: () => Date): Promise<string | undefined> {
  try {
    const git = new GitHelper(store.projectRoot);
    await saveFileSummaries(store, git, chunk);
    await saveChunkNotes(store.projectRoot, git, chunk, { now });
    return undefined;
  } catch (err) {
    return t`Couldn't keep this chunk's explanations as margin notes: ${errorMessage(err)}`;
  }
}
