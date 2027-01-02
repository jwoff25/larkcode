import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { Chunk, Cursor, Phase, Plan, PlanChunk } from "@larkcode/schema";
import { NotTheCodeError } from "./bug-hunt.js";
import { forChunk } from "./call-log.js";
import { applyChunk, chunkBeingFixed, takeBackWrittenFiles } from "./chunk-files.js";
import { isFixing } from "./chunk-fix.js";
import { chunkCheckpointLabel, currentChunk, withStatus } from "./chunk-state.js";
import { type ChunkWriterOptions, type WrittenChunk, writeChunk } from "./chunk-writer.js";
import { LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { moveTo, phaseAfterPresent, requirePhase } from "./phases.js";
import { assertNotReadOnly } from "./read-only.js";
import { HarnessStore } from "./store.js";

/** Options for `nextChunk`. */
export type NextChunkOptions = ChunkWriterOptions;

/** The chunk waiting for the user's decision, with its place in the plan. */
export interface PresentedChunk {
  chunk: Chunk;
  planChunk: PlanChunk;
  /** 1-based position in the plan. */
  position: number;
  total: number;
  /** True when this call wrote the chunk; false when it was already waiting and is only shown again. */
  isNew: boolean;
  /** Chunks passed over on the way because the user had already written them. */
  skipped: PlanChunk[];
  /**
   * QUIZ when the chunk has a quiz to take first (quizzes are on), VERIFY when it has manual tests to do (manual
   * tests are on), AWAIT_DECISION otherwise.
   */
  phase: Extract<Phase, "QUIZ" | "VERIFY" | "AWAIT_DECISION">;
}

/** What `nextChunk` did: presented a chunk, or found every remaining chunk already written by the user. */
export type NextChunkResult = ({ done: false } & PresentedChunk) | { done: true; skipped: PlanChunk[] };

/**
 * Brings the session to AWAIT_DECISION with the current chunk applied to the working tree, and returns it.
 * At GENERATE_CHUNK it snapshots the project, takes the chunk's code from the answer key's stage (or, when the user
 * has changed the project since the plan was made, has the chunker rewrite it to fit and build-checks it), has the
 * explainer annotate it, saves `chunks/NNN/chunk.json` and writes the chunk's files. A chunk the user has already
 * written (marked `skipped` by a review, or one whose code the project already has) is skipped: it is checkpointed as
 * it is and the next one is prepared; after the last chunk the session is DONE. At PRESENT (an interrupted run) it
 * finishes writing the files. The session then waits at QUIZ when quizzes are on (`optional` or `gated`), else at
 * VERIFY when manual tests are on, otherwise at AWAIT_DECISION. A chunk the user approved before going back past it,
 * with nothing before it changed since, comes back at once, still approved, at AWAIT_DECISION (see `back`). At QUIZ, VERIFY or AWAIT_DECISION it only returns the
 * waiting chunk.
 * A chunk sent back to be fixed whose code turns out not to be at fault is on show again as it was (`isNew` is false),
 * after a `fix-not-the-code` event that says why.
 * @throws LarkCodeError at the wrong phase, when a model or check fails, or when the user changed one of the
 * chunk's files while it was being written (the session then goes back to GENERATE_CHUNK, and any of the chunk's
 * files already written are put back as they were). A chunk being fixed stays in the files until the fix is ready, and
 * in that case stays there, at ALTERNATIVE.
 */
export async function nextChunk(projectRoot: string, options: NextChunkOptions): Promise<NextChunkResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`write the next chunk`);
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  let cursor = await store.readCursor();
  requirePhase(
    cursor,
    ["GENERATE_CHUNK", "ALTERNATIVE", "PRESENT", "QUIZ", "VERIFY", "AWAIT_DECISION"],
    t`show the next chunk`,
  );
  let plan = await store.readPlan();
  const git = new GitHelper(root, { signal: options.signal });
  const skipped: PlanChunk[] = [];

  if (cursor.phase === "QUIZ" || cursor.phase === "VERIFY" || cursor.phase === "AWAIT_DECISION") {
    return waitingChunk(store, plan, cursor, cursor.phase);
  }

  let chunk: Chunk | undefined;
  let isApproved = false;
  while (cursor.phase === "GENERATE_CHUNK" || cursor.phase === "ALTERNATIVE") {
    const { planChunk, index } = currentChunk(plan, cursor);
    const how = cursor.phase === "ALTERNATIVE" ? "alternative" : "planned";
    let written: WrittenChunk | undefined;
    try {
      if (planChunk.status !== "skipped") {
        written = await forChunk(planChunk.id, () => writeChunk({ root, store, git, plan, index, options, now }, how));
      }
    } catch (err) {
      if (!(err instanceof NotTheCodeError) || !isFixing(planChunk)) throw err;
      options.onProgress?.({ type: "fix-not-the-code", message: err.message });
      const phase = await phaseBeforeFix(store);
      plan = await withoutLastAttempt(store, plan, planChunk);
      cursor = await moveTo(store, cursor, phase, { now });
      return waitingChunk(store, plan, cursor, phase);
    }
    if (written) {
      ({ chunk, isApproved } = written);
      await store.writeChunk(chunk);
      // An alternative rewrites the plan entry (title, intent, files) for the new approach.
      plan = { chunks: plan.chunks.map((c, i) => (i === index ? written.planChunk : c)) };
      await store.writePlan(plan);
      cursor = await moveTo(store, cursor, "PRESENT", { now });
      break;
    }
    options.onProgress?.({ type: "chunk-skipped", chunk: planChunk });
    ({ plan, cursor } = await skipChunk({ store, git, plan, cursor, index, now }));
    skipped.push(planChunk);
  }
  if (cursor.phase === "DONE") return { done: true, skipped };

  const { planChunk, index } = currentChunk(plan, cursor);
  chunk ??= await store.readChunk(planChunk.id);
  // The version a fix takes the place of is still in the files, so only what the fix changes is written.
  const replaced = await chunkBeingFixed(git, planChunk);
  const conflict = await applyChunk(root, git, chunk, replaced);
  if (conflict !== undefined) {
    await takeBackWrittenFiles(root, git, chunk, replaced);
    if (replaced !== undefined) {
      await moveTo(store, cursor, "ALTERNATIVE", { now });
      throw new LarkCodeError(
        t`${conflict} changed while "${planChunk.title}" was being fixed, so LarkCode didn't overwrite it and the chunk is as it was before the fix. Undo that change, then have the chunk written again.`,
      );
    }
    await moveTo(store, cursor, "GENERATE_CHUNK", { now });
    throw new LarkCodeError(
      t`${conflict} changed while "${planChunk.title}" was being written, so LarkCode didn't overwrite it. Run "larkcode next" to write the chunk again on top of your change.`,
    );
  }
  // A chunk the user approved before going back past it comes back approved: no quiz, tests or decision again.
  const presentedPlan = withStatus(plan, planChunk.id, isApproved ? "approved" : "presented");
  await store.writePlan(presentedPlan);
  const phase = isApproved ? "AWAIT_DECISION" : phaseAfterPresent(await store.readConfig());
  await moveTo(store, cursor, phase, { now });
  return {
    done: false,
    chunk,
    planChunk: presentedPlan.chunks[index] ?? planChunk,
    position: index + 1,
    total: plan.chunks.length,
    isNew: true,
    skipped,
    phase,
  };
}

/** The chunk that waits for the user at `phase`, as it was last shown. */
async function waitingChunk(
  store: HarnessStore,
  plan: Plan,
  cursor: Cursor,
  phase: PresentedChunk["phase"],
): Promise<NextChunkResult> {
  const { planChunk, index } = currentChunk(plan, cursor);
  const chunk = await store.readChunk(planChunk.id);
  const position = index + 1;
  return { done: false, chunk, planChunk, position, total: plan.chunks.length, isNew: false, skipped: [], phase };
}

/** Where the chunk on show waited when the user sent it back to be fixed. */
async function phaseBeforeFix(store: HarnessStore): Promise<PresentedChunk["phase"]> {
  const sentBack = (await store.readLog()).findLast(
    (event) => event.type === "transition" && event.to === "ALTERNATIVE" && event.from !== "PRESENT",
  );
  const from = sentBack?.type === "transition" ? sentBack.from : undefined;
  if (from === "QUIZ" || from === "VERIFY" || from === "AWAIT_DECISION") return from;
  return phaseAfterPresent(await store.readConfig());
}

/** Takes back the newest attempt of `planChunk`, a fix it turned out not to need, so it is on show as it was. */
async function withoutLastAttempt(store: HarnessStore, plan: Plan, planChunk: PlanChunk): Promise<Plan> {
  const shown: PlanChunk = { ...planChunk, status: "presented", attempts: planChunk.attempts.slice(0, -1) };
  const restored = { chunks: plan.chunks.map((chunk) => (chunk.id === planChunk.id ? shown : chunk)) };
  await store.writePlan(restored);
  return restored;
}

/**
 * Passes over a chunk the user has already written: checkpoints the project as `chunk-NNN`, marks the chunk
 * `skipped` and moves to the next chunk, or to DONE.
 */
async function skipChunk(context: {
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  cursor: Cursor;
  index: number;
  now: () => Date;
}): Promise<{ plan: Plan; cursor: Cursor }> {
  const { store, git, cursor, index, now } = context;
  const planChunk = context.plan.chunks[index];
  if (!planChunk) throw new Error(`skipChunk: no chunk at index ${index}`);
  const checkpoint = await git.checkpoint(
    chunkCheckpointLabel(planChunk.id),
    `LarkCode: chunk ${planChunk.id} skipped (already written)`,
  );
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: planChunk.id });
  const plan = withStatus(context.plan, planChunk.id, "skipped");
  await store.writePlan(plan);
  const next = plan.chunks[index + 1];
  const moved = await moveTo(store, cursor, next ? "GENERATE_CHUNK" : "DONE", {
    now,
    chunkId: next ? next.id : null,
    approvedSha: checkpoint.sha,
  });
  return { plan, cursor: moved };
}
