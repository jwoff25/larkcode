import { resolve } from "node:path";
import { assertNever, type Checks, type ChunkId, type Cursor, type Phase, type PlanChunk } from "@stepwise/schema";
import { StepwiseError } from "./errors.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { HarnessStore } from "./store.js";

/** The label of the checkpoint taken when the spec is approved; the answer key builds on it. */
export const SPEC_CHECKPOINT_LABEL = "spec";

/** Options shared by the session commands. */
export interface SessionOptions {
  /** Clock override for tests. */
  now?: () => Date;
  signal?: AbortSignal;
}

/**
 * Moves the session to `to`: writes `cursor.json` and appends a transition to `log.jsonl`. Returns the new cursor.
 * `attempt` resets, since it counts tries within one phase.
 */
export async function moveTo(
  store: HarnessStore,
  cursor: Cursor,
  to: Phase,
  options: { now: () => Date; chunkId?: ChunkId | null; approvedSha?: string | null },
): Promise<Cursor> {
  const next: Cursor = {
    phase: to,
    chunkId: options.chunkId === undefined ? cursor.chunkId : options.chunkId,
    approvedSha: options.approvedSha === undefined ? cursor.approvedSha : options.approvedSha,
    attempt: 0,
  };
  await store.writeCursor(next);
  const ts = options.now().toISOString();
  await store.appendLog({ ts, type: "transition", from: cursor.phase, to, chunkId: next.chunkId });
  return next;
}

/**
 * Throws a `StepwiseError` naming the current phase and the next step unless the session is in one of `allowed`.
 * `action` completes "Can't ... now", such as "write a spec".
 */
export function requirePhase(cursor: Cursor, allowed: readonly Phase[], action: string): void {
  if (allowed.includes(cursor.phase)) return;
  throw new StepwiseError(`Can't ${action} now: the session is at ${cursor.phase}. ${nextStepHint(cursor.phase)}`);
}

/** What the user should do next in `phase`, as one sentence for the CLI. */
export function nextStepHint(phase: Phase): string {
  switch (phase) {
    case "INIT":
      return 'Run "stepwise init".';
    case "SPEC":
      return 'Run "stepwise spec <what you want to build>".';
    case "SPEC_REVIEW":
      return 'Read .harness/spec.md (edit it if you like), then run "stepwise approve", or ask for changes with "stepwise spec --feedback <changes>".';
    case "ANSWER_KEY":
    case "PLAN":
      return 'Run "stepwise plan".';
    case "PLAN_REVIEW":
      return 'Look over the plan with "stepwise plan", then run "stepwise approve", or ask for changes with "stepwise plan --feedback <changes>".';
    case "GENERATE_CHUNK":
    case "PRESENT":
    case "QUIZ":
    case "AWAIT_DECISION":
    case "RECONCILE":
    case "REPLAN_REVIEW":
    case "ALTERNATIVE":
    case "REPLAN":
    case "CHECKPOINT":
    case "REWIND":
      return "The plan is approved. Chunk-by-chunk delivery isn't available in this version of LarkCode yet.";
    case "DONE":
      return 'This session is finished. Run "stepwise init --force" to start another.';
    default:
      return assertNever(phase);
  }
}

/** What `approve` approved. */
export type ApproveResult =
  | { approved: "spec"; checkpoint: Checkpoint; checks: Checks | undefined }
  | { approved: "plan"; chunkCount: number; firstChunk: PlanChunk };

/**
 * Approves whatever the session is waiting on. At SPEC_REVIEW it takes the `spec` checkpoint (the base the answer
 * key builds on) and moves to ANSWER_KEY. At PLAN_REVIEW it moves to GENERATE_CHUNK at the first chunk.
 * @throws StepwiseError when the session isn't waiting for an approval.
 */
export async function approve(projectRoot: string, options: SessionOptions = {}): Promise<ApproveResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  requirePhase(cursor, ["SPEC_REVIEW", "PLAN_REVIEW"], "approve anything");

  if (cursor.phase === "SPEC_REVIEW") {
    const config = await store.readConfig();
    const git = new GitHelper(root, { signal: options.signal });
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
