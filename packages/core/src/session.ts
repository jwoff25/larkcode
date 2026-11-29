import { resolve } from "node:path";
import type { Checks, PlanChunk } from "@stepwise/schema";
import { approveChunk, type ChunkApproval } from "./delivery.js";
import { StepwiseError } from "./errors.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { HarnessStore } from "./store.js";

/** The label of the checkpoint taken when the spec is approved; the answer key builds on it. */
export const SPEC_CHECKPOINT_LABEL = "spec";

/** What `approve` approved. */
export type ApproveResult =
  | { approved: "spec"; checkpoint: Checkpoint; checks: Checks | undefined }
  | { approved: "plan"; chunkCount: number; firstChunk: PlanChunk }
  | ({ approved: "chunk" } & ChunkApproval);

/**
 * Approves whatever the session is waiting on. At SPEC_REVIEW it takes the `spec` checkpoint (the base the answer
 * key builds on) and moves to ANSWER_KEY. At PLAN_REVIEW it moves to GENERATE_CHUNK at the first chunk. At
 * AWAIT_DECISION it approves the presented chunk (see `approveChunk`).
 * @throws StepwiseError when the session isn't waiting for an approval.
 */
export async function approve(projectRoot: string, options: SessionOptions = {}): Promise<ApproveResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["SPEC_REVIEW", "PLAN_REVIEW", "AWAIT_DECISION"], "approve anything");
  const git = new GitHelper(root, { signal: options.signal });

  if (cursor.phase === "AWAIT_DECISION")
    return { approved: "chunk", ...(await approveChunk(store, cursor, { git, now })) };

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
