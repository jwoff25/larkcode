import { t } from "@larkcode/i18n";
import { CHECKPOINT_REF_PREFIX, type Cursor, type Plan, type PlanChunk, REF_ROOT } from "@larkcode/schema";
import { LarkCodeError } from "./errors.js";
import { HARNESS_DIR } from "./store.js";

/** The project without LarkCode's own state, which checkpoints hold, as a git pathspec relative to the project root. */
export const PROJECT_PATHSPEC: readonly string[] = [".", `:(exclude)${HARNESS_DIR}`];

/** The label of the checkpoint taken when a chunk is approved, such as `chunk-003`. */
export function chunkCheckpointLabel(chunkId: string): string {
  return `chunk-${chunkId}`;
}

/** The ref of the checkpoint taken when chunk `chunkId` was approved. */
export function approvalRef(chunkId: string): string {
  return `${CHECKPOINT_REF_PREFIX}${chunkCheckpointLabel(chunkId)}`;
}

/** The ref that keeps a rejected chunk's commit, so it can still be compared with new code and shown to the chunker. */
export function rejectedChunkRef(chunkId: string, attemptNumber: number): string {
  return `${REF_ROOT}rejected/${chunkId}-${attemptNumber}`;
}

/** The plan entry the cursor points at. */
export function currentChunk(plan: Plan, cursor: Cursor): { planChunk: PlanChunk; index: number } {
  const index = plan.chunks.findIndex((c) => c.id === cursor.chunkId);
  const planChunk = plan.chunks[index];
  if (!planChunk) {
    throw new LarkCodeError(
      t`cursor.json points at chunk ${cursor.chunkId ?? "(none)"}, which isn't in plan.json. Run "larkcode recover" to repair it or "larkcode plan" to plan again.`,
    );
  }
  return { planChunk, index };
}

/**
 * The chunk delivered after the one at `index`: chunks the user already wrote (skipped) or that a re-plan replaced
 * (superseded) are passed over, so the explanation's "next" points at code the user will actually see.
 */
export function nextDeliveredChunk(plan: Plan, index: number): PlanChunk | undefined {
  return plan.chunks.slice(index + 1).find((c) => c.status !== "skipped" && c.status !== "superseded");
}

/** `plan` with one chunk's status changed. */
export function withStatus(plan: Plan, chunkId: string, status: PlanChunk["status"]): Plan {
  return { chunks: plan.chunks.map((c) => (c.id === chunkId ? { ...c, status } : c)) };
}
