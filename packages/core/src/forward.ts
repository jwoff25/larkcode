import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ChunkId, PlanChunk } from "@larkcode/schema";
import { currentChunk } from "./chunk-state.js";
import { type NextChunkOptions, nextChunk } from "./delivery.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { changedSinceApproval } from "./kept-chunks.js";
import { assertNotReadOnly } from "./read-only.js";
import { approve } from "./session.js";
import { HarnessStore } from "./store.js";

/** What `forwardToChunk` did. */
export interface ForwardResult {
  /** The chunk now on show: `chunkId`, or the first chunk on the way that waits for a decision. */
  reached: PlanChunk;
  /** How many chunks it moved forward. */
  moved: number;
}

/**
 * Comes forward again, after going back to look at an approved chunk, to the later chunk `chunkId`: moves on from
 * each approved chunk on the way (they come back at once, still approved, while nothing before them has changed; see
 * `back`), and stops early at a chunk that waits for the user's decision.
 * @throws LarkCodeError when the chunk on show isn't approved, when the user changed it since approving it (moving on
 * would review the edits and write the later chunks again, which needs their say), or when `chunkId` isn't later.
 */
export async function forwardToChunk(
  projectRoot: string,
  chunkId: ChunkId,
  options: NextChunkOptions,
): Promise<ForwardResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  await assertNotReadOnly(store, t`go forward to a chunk`);
  const git = new GitHelper(root, { signal: options.signal });
  const startPlan = await store.readPlan();
  const targetIndex = startPlan.chunks.findIndex((c) => c.id === chunkId);
  const start = currentChunk(startPlan, await store.readCursor());
  if (targetIndex <= start.index) {
    throw new LarkCodeError(
      t`Chunk ${chunkId} isn't after "${start.planChunk.title}", so there is nothing to go forward to.`,
    );
  }
  let moved = 0;
  for (;;) {
    const [cursor, plan] = await Promise.all([store.readCursor(), store.readPlan()]);
    const { planChunk, index } = currentChunk(plan, cursor);
    if (index >= targetIndex || cursor.phase !== "AWAIT_DECISION" || planChunk.status !== "approved") {
      if (moved > 0) return { reached: planChunk, moved };
      throw new LarkCodeError(
        t`"${planChunk.title}" waits for your decision, so LarkCode can't go past it yet. Approve it first.`,
      );
    }
    if (await changedSinceApproval(git, planChunk.id)) {
      throw new LarkCodeError(
        t`You changed "${planChunk.title}" since you approved it. Approve it again to keep your change (the approved chunks after it are then written again on top of it), or undo your change first.`,
      );
    }
    await approve(root, { now: options.now, signal: options.signal });
    const result = await nextChunk(root, options);
    if (result.done) {
      throw new LarkCodeError(
        t`Every remaining chunk was already in your code, so there was no chunk to go forward to.`,
      );
    }
    moved++;
  }
}
