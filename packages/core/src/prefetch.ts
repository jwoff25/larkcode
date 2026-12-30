import { resolve } from "node:path";
import {
  type Chunk,
  type Config,
  type Cursor,
  isJustInTime,
  type Phase,
  type Plan,
  type PlanChunk,
  PREFETCH_REF_PREFIX,
} from "@larkcode/schema";
import { forChunk } from "./call-log.js";
import { changedFiles } from "./changed-files.js";
import { isFixing } from "./chunk-fix.js";
import { currentChunk, PROJECT_PATHSPEC } from "./chunk-state.js";
import { type ChunkWriterOptions, explainChunk, generateForPlan } from "./chunk-writer.js";
import { GitHelper } from "./git.js";
import { chunkAsApproved, EDIT_CHECK_LABEL } from "./kept-chunks.js";
import { movedOntoFix } from "./moved-chunk.js";
import { isReadOnly } from "./read-only.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { hasUserEdits } from "./user-edits.js";

/** The phases a presented chunk waits in, when the next one can be written in the background. */
const WAITING_PHASES: readonly Phase[] = ["QUIZ", "VERIFY", "AWAIT_DECISION"];

/** What a chunk written ahead of time was written from. */
export interface PrefetchBase {
  /** The plan entry as it read when the writing started. */
  planChunk: PlanChunk;
  /** The project it is written on. */
  baseSha: string;
}

/** Options for `prefetchNextChunk`. */
export interface PrefetchOptions extends ChunkWriterOptions {
  /** Called when there is a chunk to write, before any model is asked (see `isPrefetchUsable`). */
  onStarted?: (base: PrefetchBase) => void;
}

/** What `prefetchNextChunk` did: wrote the next chunk ahead of time, or why it didn't. */
export type PrefetchResult =
  | { outcome: "prefetched"; chunk: PlanChunk }
  | { outcome: "not-needed"; reason: "not-waiting" | "not-just-in-time" | "no-next-chunk" | "already-prefetched" }
  /** The project already does what the next chunk asks, or the session moved on while it was written. */
  | { outcome: "discarded" };

/**
 * Writes and explains the next chunk of a just-in-time plan in the background, while the user reviews the current
 * one, so it is ready the moment they approve. It is written on the current chunk as presented and saved as
 * `chunks/NNN/prefetch.json`; `nextChunk` uses it only when the project is still exactly that and the plan entry
 * unchanged (no edits, quick changes or re-plans in between), and writes the chunk afresh otherwise. The user may
 * approve the current chunk before this is done: the client then waits for it and calls `nextChunk`. Never moves the
 * session, and never touches the working tree.
 * @throws LarkCodeError when a model or check fails; the prefetch is then simply missing.
 */
export async function prefetchNextChunk(projectRoot: string, options: PrefetchOptions): Promise<PrefetchResult> {
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  const git = new GitHelper(root, { signal: options.signal });
  const target = await prefetchTarget(store, git, cursor);
  if (target.outcome === "not-needed") return target;
  const { plan, index, next, baseSha } = target;
  options.onStarted?.({ planChunk: next, baseSha });

  const [config, spec] = await Promise.all([store.readConfig(), store.readText(HARNESS_FILES.spec)]);
  const context = { root, store, git, plan, index: index + 1, options, now, config, spec };
  const chunk = await forChunk(
    next.id,
    async () => (await movedOnto(context, target)) ?? (await written(context, target)),
  );
  if (chunk === undefined) return { outcome: "discarded" };

  // The user may have gone back or changed the plan while the chunk was written. If they approved the current chunk,
  // the session now waits for exactly this one. If they sent it back to be fixed, this one is moved onto the fix.
  const after = await store.readCursor();
  const isWaiting = WAITING_PHASES.includes(after.phase) || (await isBeingFixed(store, after));
  if (!(after.chunkId === cursor.chunkId && isWaiting) && !isNextUp(after, next)) return { outcome: "discarded" };
  await git.updateRef(`${PREFETCH_REF_PREFIX}${next.id}`, chunk.appliedSha);
  await store.writePrefetch({ chunkId: next.id, baseSha, planChunk: next, chunk });
  return { outcome: "prefetched", chunk: next };
}

/** What writing the next chunk, or moving it, works with. */
interface NextChunkContext {
  root: string;
  store: HarnessStore;
  git: GitHelper;
  plan: Plan;
  /** The next chunk's place in the plan. */
  index: number;
  options: PrefetchOptions;
  now: () => Date;
  config: Config;
  spec: string;
}

/** The next chunk as it was written before the current one was fixed, moved onto the fix (see `movedOntoFix`). */
async function movedOnto(
  { store, git, plan, index, options, config, spec }: NextChunkContext,
  { next, baseSha }: { next: PlanChunk; baseSha: string },
): Promise<Chunk | undefined> {
  const current = plan.chunks[index - 1];
  if (current === undefined) return undefined;
  return movedOntoFix({ store, git, options, config, spec, explaining: { plan, index }, current, next, baseSha });
}

/** The next chunk written and explained; undefined when the project already does what it asks. */
async function written(
  context: NextChunkContext,
  { next, baseSha }: { next: PlanChunk; baseSha: string },
): Promise<Chunk | undefined> {
  const { git, options } = context;
  const { sha } = await generateForPlan({
    ...context,
    baseSha,
    planChunk: next,
    onProgress: options.onProgress ?? (() => {}),
  });
  if (!(await git.hasChanges(baseSha, sha, PROJECT_PATHSPEC))) return undefined;
  const files = await changedFiles(git, baseSha, sha);
  const explanation = await explainChunk({ ...context, planChunk: next, files });
  return {
    id: next.id,
    baseSha,
    appliedSha: sha,
    source: "generated",
    changes: files.map((f) => ({ file: f.path, patch: f.patch })),
    ...explanation,
    verify: next.verify,
  };
}

/** Whether the chunk the session is at was sent back to be fixed, and the fix is being written. */
async function isBeingFixed(store: HarnessStore, { phase, chunkId }: Cursor): Promise<boolean> {
  if (phase !== "ALTERNATIVE") return false;
  const chunk = (await store.readPlan()).chunks.find(({ id }) => id === chunkId);
  return chunk !== undefined && isFixing(chunk);
}

/** Whether the session is about to write `planChunk`: the user has approved the chunk before it. */
function isNextUp(cursor: Cursor, planChunk: PlanChunk): boolean {
  return cursor.phase === "GENERATE_CHUNK" && cursor.chunkId === planChunk.id;
}

/**
 * Whether `nextChunk` could still use the chunk being written on `base`. False once the session is about to write a
 * chunk and it is another one, its plan entry changed, or the user edited the project: waiting for it would be for
 * nothing. `nextChunk` checks the same again when it takes the chunk.
 */
export async function isPrefetchUsable(projectRoot: string, { planChunk, baseSha }: PrefetchBase): Promise<boolean> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  if (WAITING_PHASES.includes(cursor.phase)) return true;
  if (!isNextUp(cursor, planChunk)) return false;
  const entry = (await store.readPlan()).chunks.find((c) => c.id === planChunk.id);
  if (JSON.stringify(entry) !== JSON.stringify(planChunk)) return false;
  const git = new GitHelper(root);
  const now = await git.checkpoint(EDIT_CHECK_LABEL, `LarkCode: looking for edits before chunk ${planChunk.id}`);
  return !(await hasUserEdits(git, baseSha, now.sha));
}

/**
 * Whether the session waits on the user with a next chunk that `prefetchNextChunk` would write now: clients call it
 * after every step and when a project opens, so the next chunk is being written whenever the user is reviewing.
 */
export async function canPrefetchNextChunk(projectRoot: string): Promise<boolean> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const target = await prefetchTarget(store, new GitHelper(root), await store.readCursor());
  return target.outcome === "write";
}

type PrefetchTarget =
  | Extract<PrefetchResult, { outcome: "not-needed" }>
  | { outcome: "write"; plan: Plan; index: number; next: PlanChunk; baseSha: string };

/** The chunk a prefetch would write, on which base, or why there is none. */
async function prefetchTarget(store: HarnessStore, git: GitHelper, cursor: Cursor): Promise<PrefetchTarget> {
  if (!WAITING_PHASES.includes(cursor.phase) || (await isReadOnly(store))) {
    return { outcome: "not-needed", reason: "not-waiting" };
  }
  if (!isJustInTime(await store.readAnswerKey())) return { outcome: "not-needed", reason: "not-just-in-time" };
  const plan = await store.readPlan();
  const { planChunk: current, index } = currentChunk(plan, cursor);
  const next = plan.chunks[index + 1];
  if (next?.status !== "pending") return { outcome: "not-needed", reason: "no-next-chunk" };
  // The next chunk builds on the current one as presented, or as approved when the user went back to look at it.
  const { appliedSha: baseSha } = await chunkAsApproved(git, current, await store.readChunk(current.id));
  const existing = await store.tryReadPrefetch(next.id);
  // A chunk kept from before (see `back`) or already prefetched on the same files is ready as it is.
  if (
    existing !== undefined &&
    JSON.stringify(existing.planChunk) === JSON.stringify(next) &&
    !(await hasUserEdits(git, existing.baseSha, baseSha))
  ) {
    return { outcome: "not-needed", reason: "already-prefetched" };
  }
  return { outcome: "write", plan, index, next, baseSha };
}
