import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import {
  ANSWER_KEY_REF,
  ANSWER_KEY_STAGE_REF_PREFIX,
  CHECKPOINT_REF_PREFIX,
  type ChunkId,
  chunkName,
  emptyPlan,
  type Phase,
  type PlanChunk,
} from "@larkcode/schema";
import { keepForNextPlan } from "./big-requests.js";
import { LarkCodeError } from "./errors.js";
import { type Checkpoint, GitHelper } from "./git.js";
import { moveTo, nextStepHint, type SessionOptions } from "./phases.js";
import { clearQueuedFixes, requeueAddedFixes } from "./queued-fixes.js";
import { assertNotReadOnly } from "./read-only.js";
import { back } from "./rewind.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { SPEC_TEMPLATE } from "./templates.js";

/**
 * Where `restartSession` takes the session: the plan's review with every chunk undone (`plan`), the spec's review
 * with the plan and answer key dropped (`spec`), or a blank SPEC for a new request, with the task's spec gone too
 * (`fresh`).
 */
export type RestartTarget = "plan" | "spec" | "fresh";

/** The label of the checkpoint taken before a restart or a jump back, i.e. `refs/larkcode/checkpoints/before-restart`. */
export const BEFORE_RESTART_CHECKPOINT_LABEL = "before-restart";

/** Phases in which a chunk is being delivered, so `back` can step through them. */
export const DELIVERY_PHASES: readonly Phase[] = [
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
];

/** Phases before the spec is approved, where nothing has been planned yet. */
const BEFORE_SPEC_PHASES: readonly Phase[] = ["INIT", "SPEC", "SPEC_REVIEW"];

/** What a restart or a jump did. */
export interface RestartResult {
  /** False when the session was already there, so nothing changed. */
  moved: boolean;
  /** The phase the session is at now. */
  phase: Phase;
  /** How many chunks were taken out of the project's files on the way. */
  undoneChunks: number;
  /** The project and LarkCode's state as they were before, so nothing is lost; undefined when nothing moved. */
  saved: Checkpoint | undefined;
}

/** Options for `restartSession` and `goToChunk`. */
export interface RestartOptions extends SessionOptions {
  /** With `fresh`, keeps the fixes the user asked for on their own (see `queueFix`) for the next task's plan. */
  keepsFixes?: boolean;
}

/**
 * Starts the task over from `target`, from any phase, so the user is never stuck in the phase they were in. It first
 * takes a `before-restart` checkpoint of the project and LarkCode's state, then steps `back` chunk by chunk to the
 * plan's review, putting each chunk's files back as they were before it (edits to those files included: the checkpoint
 * keeps them). Files the user changed that no chunk touched are left alone.
 *
 * - `plan`: waits at PLAN_REVIEW with the same plan, every chunk pending and its delivery history dropped, so the plan
 *   can be approved again or rewritten from feedback.
 * - `spec`: also drops the plan and the answer key and waits at SPEC_REVIEW with the same spec.
 * - `fresh`: also clears the request and the spec and waits at SPEC for a new request (as `startNewTask` does when a
 *   task is finished).
 * @throws LarkCodeError when there is nothing to restart yet (no plan for `plan`, no spec for `spec`), or in explain mode.
 */
export async function restartSession(
  projectRoot: string,
  target: RestartTarget,
  options: RestartOptions = {},
): Promise<RestartResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  await assertNotReadOnly(store, t`start over`);
  const now = options.now ?? (() => new Date());
  const start = await store.readCursor();
  if (isAlreadyAt(start.phase, target)) return { moved: false, phase: start.phase, undoneChunks: 0, saved: undefined };
  if (start.phase === "INIT") throw new LarkCodeError(t`Set LarkCode up first with "larkcode init".`);
  if (target === "plan" && (BEFORE_SPEC_PHASES.includes(start.phase) || !(await hasPlan(store)))) {
    throw new LarkCodeError(t`There is no plan to start over from yet. Approve the spec and write the plan first.`);
  }
  if (target === "spec" && start.phase === "SPEC") {
    throw new LarkCodeError(t`There is no spec to start over from yet. ${nextStepHint("SPEC")}`);
  }

  const git = new GitHelper(root, { signal: options.signal });
  const saved = await saveBeforeRestart(store, git, now);
  const undoneChunks = await backToPlan(root, store, options);

  if (target === "plan") {
    await forgetDelivery(store);
    return { moved: true, phase: "PLAN_REVIEW", undoneChunks, saved };
  }

  let cursor = await store.readCursor();
  if (cursor.phase !== "SPEC_REVIEW") {
    // The spec's checkpoint is the project as the spec was approved; after the chunks are undone, it is the project
    // as it is now (bar the user's own edits), so approving the spec again starts from the same place.
    const specSha = await specCheckpoint(store, cursor.approvedSha);
    // Fixes the user asked for aren't part of the plan being scrapped: they wait for the next one.
    await requeueAddedFixes(store);
    await forgetDelivery(store);
    await Promise.all([
      rm(store.path(HARNESS_FILES.answerKey), { force: true }),
      rm(store.path(HARNESS_FILES.lld), { force: true }),
      store.writePlan(emptyPlan()),
      git.deleteRefs(ANSWER_KEY_STAGE_REF_PREFIX),
      git.deleteRefs(ANSWER_KEY_REF),
    ]);
    cursor = await moveTo(store, cursor, "SPEC_REVIEW", { now, chunkId: null, approvedSha: specSha });
  }
  if (target === "spec") return { moved: true, phase: "SPEC_REVIEW", undoneChunks, saved };

  await Promise.all([
    ...(options.keepsFixes ? [] : [clearQueuedFixes(store)]),
    keepForNextPlan(store),
    rm(store.path(HARNESS_FILES.request), { force: true }),
    store.writeText(HARNESS_FILES.spec, SPEC_TEMPLATE),
  ]);
  await moveTo(store, cursor, "SPEC", { now, chunkId: null });
  return { moved: true, phase: "SPEC", undoneChunks, saved };
}

/** What `goToChunk` did. */
export interface GoToChunkResult extends RestartResult {
  /** The chunk now waiting for the user's decision again. */
  reopened: PlanChunk;
}

/**
 * Continues the task from chunk `chunkId`, an earlier chunk that was already presented: takes a `before-restart`
 * checkpoint, then steps `back` until that chunk waits for a decision again, putting the later chunks' files back as
 * they were before them. From there the user can approve it and carry on, reject it or keep going back.
 * @throws LarkCodeError when no chunk is being delivered, or `chunkId` isn't an earlier presented chunk.
 */
export async function goToChunk(
  projectRoot: string,
  chunkId: ChunkId,
  options: RestartOptions = {},
): Promise<GoToChunkResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  await assertNotReadOnly(store, t`go back to a chunk`);
  const now = options.now ?? (() => new Date());
  const [cursor, plan] = await Promise.all([store.readCursor(), store.readPlan()]);
  const target = plan.chunks.find((c) => c.id === chunkId);
  if (!target) {
    const known = plan.chunks.map((c) => c.id).join(", ") || "none";
    throw new LarkCodeError(t`There is no chunk ${chunkId} in the plan (its chunks: ${known}).`);
  }
  if (!DELIVERY_PHASES.includes(cursor.phase)) {
    throw new LarkCodeError(
      t`No chunk is being delivered yet, so there is nothing to go back to (the session is at ${cursor.phase}).`,
    );
  }
  const name = chunkName(plan, chunkId);
  if (cursor.phase === "AWAIT_DECISION" && cursor.chunkId === chunkId) {
    return { moved: false, phase: cursor.phase, undoneChunks: 0, saved: undefined, reopened: target };
  }
  const currentIndex =
    cursor.phase === "DONE" ? plan.chunks.length : plan.chunks.findIndex((c) => c.id === cursor.chunkId);
  const targetIndex = plan.chunks.indexOf(target);
  if (targetIndex > currentIndex) {
    throw new LarkCodeError(t`${name} hasn't been delivered yet, so you can only go back to earlier chunks.`);
  }
  // At the current chunk itself, only leaving a review or a re-plan reopens it; otherwise it is already on show.
  if (targetIndex === currentIndex && !REOPENS_CURRENT.includes(cursor.phase)) {
    return { moved: false, phase: cursor.phase, undoneChunks: 0, saved: undefined, reopened: target };
  }
  if (target.status !== "approved" && target.status !== "presented") {
    throw new LarkCodeError(t`${name} was never shown (${target.status}), so there is nothing to reopen.`);
  }

  const git = new GitHelper(root, { signal: options.signal });
  const saved = await saveBeforeRestart(store, git, now);
  let undoneChunks = 0;
  for (let steps = 0; steps <= plan.chunks.length + 2; steps++) {
    const result = await back(root, { ...options, discardEdits: true });
    if (result.undone) undoneChunks++;
    if (result.reopened?.id === chunkId) {
      return { moved: true, phase: "AWAIT_DECISION", undoneChunks, saved, reopened: result.reopened };
    }
    if (!result.reopened) break;
  }
  throw new LarkCodeError(
    t`Went back past ${name} without reopening it. The session is at the plan's review now; everything before is in ${saved.ref}.`,
  );
}

/** Phases where `back` reopens the current chunk itself rather than the one before it. */
const REOPENS_CURRENT: readonly Phase[] = ["RECONCILE", "REPLAN", "REPLAN_REVIEW"];

function isAlreadyAt(phase: Phase, target: RestartTarget): boolean {
  if (target === "plan") return phase === "PLAN_REVIEW";
  if (target === "spec") return phase === "SPEC_REVIEW";
  return phase === "SPEC";
}

async function hasPlan(store: HarnessStore): Promise<boolean> {
  const plan = await store.readPlan().catch(() => emptyPlan());
  return plan.chunks.length > 0;
}

/** Checkpoints the project and LarkCode's state as they are, and logs it, so a restart never loses work. */
async function saveBeforeRestart(store: HarnessStore, git: GitHelper, now: () => Date): Promise<Checkpoint> {
  const checkpoint = await git.checkpoint(BEFORE_RESTART_CHECKPOINT_LABEL, "LarkCode: before restart");
  const { chunkId } = await store.readCursor();
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId });
  return checkpoint;
}

/** Steps `back` until the session is at the plan's review (or earlier), discarding edits to chunk files. */
async function backToPlan(root: string, store: HarnessStore, options: RestartOptions): Promise<number> {
  const limit = (await store.readPlan().catch(() => emptyPlan())).chunks.length + 3;
  let undone = 0;
  for (let steps = 0; steps < limit; steps++) {
    if (!DELIVERY_PHASES.includes((await store.readCursor()).phase)) return undone;
    const result = await back(root, { ...options, discardEdits: true });
    if (result.undone) undone++;
  }
  throw new LarkCodeError(
    t`Couldn't step back to the plan: the session kept moving. Try again, or go back step by step.`,
  );
}

/** Drops what delivering the chunks left: their records (explanations, quizzes, reviews, attempts) and any re-plan. */
async function forgetDelivery(store: HarnessStore): Promise<void> {
  const plan = await store.readPlan();
  await Promise.all([
    rm(store.path("chunks"), { recursive: true, force: true, maxRetries: 5 }),
    rm(store.path(HARNESS_FILES.replan), { force: true }),
    // Rejected approaches are forgotten too: starting over means every chunk gets a fresh first try.
    store.writePlan({
      chunks: plan.chunks.map((c) => ({
        ...c,
        attempts: [],
        status: c.status === "superseded" ? c.status : "pending",
      })),
    }),
  ]);
}

/** The checkpoint the spec was approved at: the answer key's base, else the cursor's, else the `spec` checkpoint. */
async function specCheckpoint(store: HarnessStore, fallback: string | null): Promise<string | null> {
  try {
    return (await store.readAnswerKey()).baseSha;
  } catch {
    return fallback;
  }
}

/** The ref a restart's checkpoint is saved under, for messages. */
export const BEFORE_RESTART_REF = `${CHECKPOINT_REF_PREFIX}${BEFORE_RESTART_CHECKPOINT_LABEL}`;
