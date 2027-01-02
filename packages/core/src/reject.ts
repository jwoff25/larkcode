import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { Attempt, PlanChunk } from "@larkcode/schema";
import { keepShownFiles, unapplyChunk } from "./chunk-files.js";
import { currentChunk, rejectedChunkRef } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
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
 * Rejects whatever the session is waiting on. At QUIZ, VERIFY or AWAIT_DECISION it takes the presented chunk out of
 * the working tree (refusing where the user has changed its files, unless `discardEdits`), records the rejected
 * approach in the plan entry's `attempts` (with a ref that keeps its code) and moves to ALTERNATIVE, where `nextChunk`
 * writes a different approach. At REPLAN_REVIEW it declines the proposed re-plan (see `declineReplan`).
 * @throws LarkCodeError at the wrong phase, or when taking the chunk out would lose the user's changes.
 */
export async function reject(projectRoot: string, options: RejectOptions = {}): Promise<RejectResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`reject anything`);
  const store = new HarnessStore(resolve(projectRoot));
  const cursor = await store.readCursor();
  requirePhase(cursor, ["QUIZ", "VERIFY", "AWAIT_DECISION", "REPLAN_REVIEW"], t`reject anything`);
  if (cursor.phase === "REPLAN_REVIEW") {
    return {
      rejected: "replan",
      nextChunk: await declineReplan(store, cursor, { now: options.now ?? (() => new Date()) }),
    };
  }
  const reason = options.reason?.trim();
  return { rejected: "chunk", ...(await sendBackChunk(projectRoot, reason ? { reason } : {}, options)) };
}

/** Options for `fixChunk`. */
export interface FixChunkOptions extends SessionOptions {
  /** What is wrong with the chunk, and the fix if the user (or the chat) said: "the room page says closed...". */
  problem: string;
  /** Fix the chunk even where the user has changed its files since it was presented, losing those changes. */
  discardEdits?: boolean;
}

/**
 * Sends the chunk on show back to be fixed: a problem the user found in it, often while trying its manual tests. Like
 * a rejection it moves to ALTERNATIVE, but the attempt is recorded as a `fix`, so `nextChunk` writes the chunk again
 * with the same approach and the problem fixed (in any project file the fix needs), rather than a different approach.
 * The chunk stays in the working tree, so the user can go on trying it, until `nextChunk` puts the fix in its place.
 * @throws LarkCodeError when no chunk is on show, or when the fix would overwrite the user's changes.
 */
export async function fixChunk(
  projectRoot: string,
  options: FixChunkOptions,
): Promise<{ chunkId: string; attempt: Attempt; files: string[] }> {
  const store = new HarnessStore(resolve(projectRoot));
  await assertNotReadOnly(store, t`fix the chunk`);
  requirePhase(await store.readCursor(), ["QUIZ", "VERIFY", "AWAIT_DECISION"], t`fix the chunk`);
  const problem = options.problem.trim();
  if (!problem) throw new LarkCodeError(t`Say what's wrong with the chunk, so LarkCode knows what to fix.`);
  return sendBackChunk(projectRoot, { reason: problem, kind: "fix" }, options);
}

/**
 * Records `why` as an attempt of the chunk on show and moves to ALTERNATIVE. A rejected chunk is taken out of the
 * working tree; one to be fixed stays in it.
 */
async function sendBackChunk(
  projectRoot: string,
  why: Pick<Attempt, "reason" | "kind">,
  options: SessionOptions & { discardEdits?: boolean },
): Promise<{ chunkId: string; attempt: Attempt; files: string[] }> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  const git = new GitHelper(root, { signal: options.signal });
  const plan = await store.readPlan();
  const { planChunk } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const onEdits = options.discardEdits ? "discard" : "refuse";
  const files =
    why.kind === "fix"
      ? await keepShownFiles(root, git, chunk, onEdits)
      : await unapplyChunk(root, git, chunk, onEdits, "reject");
  const attempt: Attempt = { summary: chunk.summary, ...why, sha: chunk.appliedSha };
  await git.updateRef(rejectedChunkRef(planChunk.id, planChunk.attempts.length + 1), chunk.appliedSha);
  await store.writePlan({
    chunks: plan.chunks.map((c) =>
      c.id === planChunk.id ? { ...c, status: "pending", attempts: [...c.attempts, attempt] } : c,
    ),
  });
  await moveTo(store, cursor, "ALTERNATIVE", { now: options.now ?? (() => new Date()) });
  return { chunkId: planChunk.id, attempt, files };
}
