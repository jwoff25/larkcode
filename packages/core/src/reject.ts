import { resolve } from "node:path";
import type { Attempt, PlanChunk } from "@larkcode/schema";
import { unapplyChunk } from "./chunk-files.js";
import { currentChunk, rejectedChunkRef } from "./chunk-state.js";
import { GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { declineReplan } from "./replan.js";
import { HarnessStore } from "./store.js";

/** Options for `reject`. */
export interface RejectOptions extends SessionOptions {
  /** Why the user rejected the chunk, such as "too complex" or "wrong library". Optional. */
  reason?: string;
  /** Reject the chunk even where the user has changed its files since it was presented, losing those changes. */
  discardEdits?: boolean;
}

/** What `reject` turned down: the presented chunk, or a proposed re-plan (the old plan stays). */
export type RejectResult =
  | { rejected: "chunk"; chunkId: string; attempt: Attempt; files: string[] }
  | { rejected: "replan"; nextChunk: PlanChunk | undefined };

/**
 * Rejects whatever the session is waiting on. At QUIZ or AWAIT_DECISION it takes the presented chunk out of the working tree
 * (refusing where the user has changed its files, unless `discardEdits`), records the rejected approach in the plan
 * entry's `attempts` (with a ref that keeps its code) and moves to ALTERNATIVE, where `nextChunk` writes a different
 * approach. At REPLAN_REVIEW it declines the proposed re-plan (see `declineReplan`).
 * @throws LarkCodeError at the wrong phase, or when taking the chunk out would lose the user's changes.
 */
export async function reject(projectRoot: string, options: RejectOptions = {}): Promise<RejectResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "reject anything");
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ", "VERIFY", "AWAIT_DECISION", "REPLAN_REVIEW"], "reject anything");
  if (cursor.phase === "REPLAN_REVIEW") {
    return { rejected: "replan", nextChunk: await declineReplan(store, cursor, { now }) };
  }

  const git = new GitHelper(root, { signal: options.signal });
  const plan = await store.readPlan();
  const { planChunk } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const files = await unapplyChunk(root, git, chunk, options.discardEdits ? "discard" : "refuse", "reject");
  const reason = options.reason?.trim();
  const attempt: Attempt = {
    summary: chunk.summary,
    ...(reason ? { reason } : {}),
    sha: chunk.appliedSha,
  };
  await git.updateRef(rejectedChunkRef(planChunk.id, planChunk.attempts.length + 1), chunk.appliedSha);
  await store.writePlan({
    chunks: plan.chunks.map((c) =>
      c.id === planChunk.id ? { ...c, status: "pending", attempts: [...c.attempts, attempt] } : c,
    ),
  });
  await moveTo(store, cursor, "ALTERNATIVE", { now });
  return { rejected: "chunk", chunkId: planChunk.id, attempt, files };
}
