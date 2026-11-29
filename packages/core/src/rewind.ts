import { resolve } from "node:path";
import { CHECKPOINT_REF_PREFIX, type ChunkId, type Plan, type PlanChunk } from "@stepwise/schema";
import { unapplyChunk } from "./chunk-files.js";
import { chunkCheckpointLabel, currentChunk, withStatus } from "./delivery.js";
import { StepwiseError } from "./errors.js";
import { GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { HarnessStore } from "./store.js";

/** Options for `back`. */
export interface BackOptions extends SessionOptions {
  /** Undo the chunk even where the user has changed its files since it was presented, losing those changes. */
  discardEdits?: boolean;
}

/** What `back` did: which chunk it took out of the working tree, if any, and where the session is now. */
export interface BackResult {
  undone: { chunkId: ChunkId; files: string[] } | undefined;
  /** The chunk now waiting for a decision again, or undefined when the session went back to PLAN_REVIEW. */
  reopened: PlanChunk | undefined;
}

/**
 * Steps back one chunk. When the current chunk has been presented, its files are put back as they were before it
 * (only where the user hasn't changed them since, unless `discardEdits`). The previous chunk then waits for a
 * decision again, with the checkpoint before it as the approved one; before the first chunk, the session returns to
 * PLAN_REVIEW. At DONE it reopens the last chunk. Other files the user changed are never touched.
 * @throws StepwiseError at the wrong phase, or when undoing would lose the user's changes.
 */
export async function back(projectRoot: string, options: BackOptions = {}): Promise<BackResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["GENERATE_CHUNK", "PRESENT", "AWAIT_DECISION", "DONE"], "go back");
  const git = new GitHelper(root, { signal: options.signal });
  let plan = await store.readPlan();

  let undone: BackResult["undone"];
  let reopenIndex: number;
  if (cursor.phase === "DONE") {
    reopenIndex = plan.chunks.length - 1;
  } else {
    const { planChunk, index } = currentChunk(plan, cursor);
    if (cursor.phase !== "GENERATE_CHUNK") {
      const chunk = await store.readChunk(planChunk.id);
      undone = {
        chunkId: chunk.id,
        files: await unapplyChunk(root, git, chunk, options.discardEdits ? "discard" : "refuse"),
      };
    }
    plan = withStatus(plan, planChunk.id, "pending");
    reopenIndex = index - 1;
  }

  const reopened = plan.chunks[reopenIndex];
  if (!reopened) {
    const answerKey = await store.readAnswerKey();
    await store.writePlan(plan);
    await moveTo(store, cursor, "PLAN_REVIEW", { now, chunkId: null, approvedSha: answerKey.baseSha });
    return { undone, reopened: undefined };
  }
  const approvedSha = await checkpointBefore(git, store, plan, reopenIndex);
  await store.writePlan(withStatus(plan, reopened.id, "presented"));
  await moveTo(store, cursor, "AWAIT_DECISION", { now, chunkId: reopened.id, approvedSha });
  return { undone, reopened };
}

/** The approved checkpoint just before chunk `index`: the previous chunk's, or the spec's for the first chunk. */
async function checkpointBefore(git: GitHelper, store: HarnessStore, plan: Plan, index: number): Promise<string> {
  const previous = plan.chunks[index - 1];
  if (!previous) return (await store.readAnswerKey()).baseSha;
  const ref = `${CHECKPOINT_REF_PREFIX}${chunkCheckpointLabel(previous.id)}`;
  const sha = await git.resolveRef(ref);
  if (sha === undefined) throw new StepwiseError(`The checkpoint ${ref} for chunk ${previous.id} is missing.`);
  return sha;
}
