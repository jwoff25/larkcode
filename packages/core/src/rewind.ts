import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ChunkId, Plan, PlanChunk } from "@larkcode/schema";
import { chunkBeingFixed, unapplyChunk } from "./chunk-files.js";
import { approvalRef, currentChunk, withStatus } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { chunkAsApproved, keepChunk } from "./kept-chunks.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { HarnessStore } from "./store.js";

/** Options for `back`. */
export interface BackOptions extends SessionOptions {
  /** Undo the chunk even where the user has changed its files since it was presented, losing those changes. */
  discardEdits?: boolean;
}

/** What `back` did: which chunk it took out of the working tree, if any, and where the session is now. */
export interface BackResult {
  undone: { chunkId: ChunkId; files: string[] } | undefined;
  /** True when `back` left an open review of the user's edits; their files are untouched. */
  leftReview: boolean;
  /** The chunk now waiting for a decision again, or undefined when the session went back to PLAN_REVIEW. */
  reopened: PlanChunk | undefined;
}

/**
 * Steps back one chunk. When the current chunk has been presented, its files are put back as they were before it
 * (only where the user hasn't changed them since, unless `discardEdits`). The previous chunk then waits for a
 * decision again, with the checkpoint before it as the approved one, unless it was approved: it stays approved, and
 * the user moves on from it without deciding again (see `approveChunk`). Before the first chunk, the session returns to
 * PLAN_REVIEW. The chunk taken out is kept, so getting to it again shows it at once (see `keepChunk`). Chunks the user
 * wrote themselves (skipped) are passed over, so the reopened chunk is the nearest one that was presented; they become
 * pending again, unless the reopened chunk is approved. At DONE it reopens the last presented chunk. At RECONCILE it leaves the review of the user's
 * edits and returns to the chunk's decision without touching any file. At ALTERNATIVE it reopens the previous chunk: a
 * rejected chunk is already out of the working tree, and one being fixed is taken out. At REPLAN and REPLAN_REVIEW it
 * drops the re-plan (the old plan stays) and reopens the approved chunk that triggered it, without touching files. Other
 * files the user changed are never touched.
 * @throws LarkCodeError at the wrong phase, or when undoing would lose the user's changes.
 */
export async function back(projectRoot: string, options: BackOptions = {}): Promise<BackResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`go back`);
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(
    cursor,
    [
      "GENERATE_CHUNK",
      "ALTERNATIVE",
      "PRESENT",
      "QUIZ",
      "VERIFY",
      "AWAIT_DECISION",
      "RECONCILE",
      "REPLAN",
      "REPLAN_REVIEW",
      "DONE",
    ],
    t`go back`,
  );
  const git = new GitHelper(root, { signal: options.signal });
  let plan = await store.readPlan();

  if (cursor.phase === "RECONCILE") {
    const { planChunk } = currentChunk(plan, cursor);
    await moveTo(store, cursor, "AWAIT_DECISION", { now });
    return { undone: undefined, leftReview: true, reopened: planChunk };
  }

  if (cursor.phase === "REPLAN" || cursor.phase === "REPLAN_REVIEW") {
    const { planChunk, index } = currentChunk(plan, cursor);
    const replan = await store.readReplan();
    await store.writeReplan({ ...replan, status: "declined" });
    const approvedSha = await checkpointBefore(git, store, plan, index);
    plan = await withoutReviewSkips(store, plan, planChunk.id);
    await store.writePlan(withStatus(plan, planChunk.id, "presented"));
    await moveTo(store, cursor, "AWAIT_DECISION", { now, approvedSha });
    return { undone: undefined, leftReview: false, reopened: planChunk };
  }

  let undone: BackResult["undone"];
  let reopenIndex: number;
  if (cursor.phase === "DONE") {
    reopenIndex = plan.chunks.length;
  } else {
    const { planChunk, index } = currentChunk(plan, cursor);
    const onEdits = options.discardEdits ? "discard" : "refuse";
    if (cursor.phase === "ALTERNATIVE") {
      const shown = await chunkBeingFixed(git, planChunk);
      if (shown) {
        const files = await unapplyChunk(root, git, { ...shown, id: planChunk.id }, onEdits);
        undone = { chunkId: planChunk.id, files };
      }
    } else if (cursor.phase !== "GENERATE_CHUNK") {
      // An approved chunk is taken out as it was approved, the user's edits then included.
      const chunk = await chunkAsApproved(git, planChunk, await store.readChunk(planChunk.id));
      // A fix that was never fully written leaves the version it replaces in some of the files.
      const replaced = cursor.phase === "PRESENT" ? await chunkBeingFixed(git, planChunk) : undefined;
      undone = {
        chunkId: chunk.id,
        files: await unapplyChunk(root, git, chunk, onEdits, "back", replaced),
      };
      // Kept, so coming forward again shows it at once (and still approved, if it was) while nothing before changes.
      await keepChunk(store, git, { plan, chunk });
    }
    plan = withStatus(plan, planChunk.id, "pending");
    reopenIndex = index;
  }
  // Step back to the nearest chunk before reopenIndex that was presented; skipped ones have nothing to show.
  reopenIndex--;
  const passed: ChunkId[] = [];
  for (let skipped = plan.chunks[reopenIndex]; skipped?.status === "skipped"; skipped = plan.chunks[reopenIndex]) {
    passed.push(skipped.id);
    reopenIndex--;
  }
  const reopened = plan.chunks[reopenIndex];
  // Under an approved chunk they stay skipped, as its approval stands. Otherwise they become pending again: the
  // reopened chunk's review (or nextChunk) decides afresh whether the user wrote them.
  if (reopened?.status !== "approved") {
    for (const id of passed) plan = withStatus(plan, id, "pending");
  }

  if (!reopened) {
    const answerKey = await store.readAnswerKey();
    await store.writePlan(plan);
    await moveTo(store, cursor, "PLAN_REVIEW", { now, chunkId: null, approvedSha: answerKey.baseSha });
    return { undone, leftReview: false, reopened: undefined };
  }
  const approvedSha = await checkpointBefore(git, store, plan, reopenIndex);
  // An approved chunk stays approved: the user is looking at it again, and moves on without deciding again unless they
  // change it. Otherwise it is decided again, so later chunks its review marked as already written are pending again.
  if (reopened.status !== "approved") {
    plan = withStatus(await withoutReviewSkips(store, plan, reopened.id), reopened.id, "presented");
  }
  await store.writePlan(plan);
  await moveTo(store, cursor, "AWAIT_DECISION", { now, chunkId: reopened.id, approvedSha });
  return { undone, leftReview: false, reopened };
}

/** The approved checkpoint just before chunk `index`: the previous chunk's, or the spec's for the first chunk. */
async function checkpointBefore(git: GitHelper, store: HarnessStore, plan: Plan, index: number): Promise<string> {
  const previous = plan.chunks[index - 1];
  if (!previous) return (await store.readAnswerKey()).baseSha;
  const ref = approvalRef(previous.id);
  const sha = await git.resolveRef(ref);
  if (sha === undefined) throw new LarkCodeError(t`The checkpoint ${ref} for chunk ${previous.id} is missing.`);
  return sha;
}

/**
 * The plan with the later chunks that chunk `chunkId`'s review marked skipped (the user had written them) pending
 * again, so approving the reopened chunk decides afresh, as `back` does for skipped chunks it passes over.
 */
export async function withoutReviewSkips(store: HarnessStore, plan: Plan, chunkId: ChunkId): Promise<Plan> {
  const [review, chunk] = await Promise.all([store.tryReadReview(chunkId), store.readChunk(chunkId)]);
  // A review of an earlier presentation of the chunk (another appliedSha) didn't mark anything this time.
  if (review === undefined || review.appliedSha !== chunk.appliedSha) return plan;
  const marked = new Set(review.items.flatMap((item) => (item.category === "early-work" ? [item.chunkId] : [])));
  return {
    chunks: plan.chunks.map((c) => (marked.has(c.id) && c.status === "skipped" ? { ...c, status: "pending" } : c)),
  };
}
