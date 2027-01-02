import { t } from "@larkcode/i18n";
import { type Chunk, type ChunkId, type Plan, type PlanChunk, PREFETCH_REF_PREFIX } from "@larkcode/schema";
import { approvalRef, PROJECT_PATHSPEC } from "./chunk-state.js";
import { LarkCodeError } from "./errors.js";
import type { GitHelper } from "./git.js";
import type { HarnessStore } from "./store.js";
import { hasUserEdits } from "./user-edits.js";

/**
 * A chunk the user had already seen, kept when they went back past it, or one written ahead of time in the
 * background (see `prefetchNextChunk`). Both are saved as `chunks/NNN/prefetch.json` and used the same way.
 */
export interface KeptChunk {
  chunkId: ChunkId;
  /** True when the user had approved it: it comes back approved, with no decision to make again. */
  isApproved: boolean;
}

/**
 * Keeps `chunk`, which `back` has just taken out of the working tree, so that getting to it again shows it at once
 * instead of writing it afresh. Pass an approved chunk as it was approved (see `chunkAsApproved`): it comes back
 * approved. A chunk still waiting for a decision is kept as presented. `takeKeptChunk` uses it only while the chunks
 * before it are unchanged.
 */
export async function keepChunk(
  store: HarnessStore,
  git: GitHelper,
  context: { plan: Plan; chunk: Chunk },
): Promise<void> {
  const { plan, chunk } = context;
  const planChunk = plan.chunks.find((c) => c.id === chunk.id);
  if (!planChunk) throw new Error(`keepChunk: no chunk ${chunk.id} in the plan`);
  await git.updateRef(`${PREFETCH_REF_PREFIX}${chunk.id}`, chunk.appliedSha);
  await store.writePrefetch({
    chunkId: chunk.id,
    baseSha: chunk.baseSha,
    // When it comes back, the plan entry reads as it does before the chunk is shown.
    planChunk: { ...planChunk, status: "pending" },
    chunk,
    ...(planChunk.status === "approved" ? { approved: true as const } : {}),
  });
}

/**
 * `chunk` as the user approved it: its files with the user's edits from before the approval, from the `chunk-NNN`
 * checkpoint, when `planChunk` is approved; the chunk as presented otherwise.
 * @throws LarkCodeError when the approved chunk's checkpoint is missing.
 */
export async function chunkAsApproved(git: GitHelper, planChunk: PlanChunk, chunk: Chunk): Promise<Chunk> {
  if (planChunk.status !== "approved") return chunk;
  const ref = approvalRef(chunk.id);
  const appliedSha = await git.resolveRef(ref);
  if (appliedSha === undefined) throw new LarkCodeError(t`The checkpoint ${ref} for chunk ${chunk.id} is missing.`);
  // Only the chunk's own files: other files the user changed meanwhile are theirs, never taken out or put back.
  const chunkFiles = new Set(chunk.changes.map((change) => change.file));
  const files = (await git.changedFiles(chunk.baseSha, appliedSha, PROJECT_PATHSPEC)).filter((f) => chunkFiles.has(f));
  // Edits that took the chunk's code back out leave nothing to show; the chunk as presented stands in.
  if (files.length === 0) return chunk;
  const changes = await Promise.all(
    files.map(async (file) => ({ file, patch: await git.diff(chunk.baseSha, appliedSha, [file]) })),
  );
  return { ...chunk, appliedSha, changes };
}

/**
 * The kept chunk for chunk `chunkId`, moved onto `baseSha`, when it was written on a project with exactly the same
 * files (see `hasUserEdits`) and from the plan entry as it reads now; undefined otherwise. The kept chunk is used up either way.
 */
export async function takeKeptChunk(
  store: HarnessStore,
  git: GitHelper,
  target: { baseSha: string; plan: Plan; chunkId: ChunkId },
): Promise<{ chunk: Chunk; isApproved: boolean } | undefined> {
  const { baseSha, plan, chunkId } = target;
  const kept = await store.tryReadPrefetch(chunkId);
  if (kept === undefined) return undefined;
  await dropKept(store, git, chunkId);
  const planChunk = plan.chunks.find((c) => c.id === chunkId);
  const isSameEntry = JSON.stringify(kept.planChunk) === JSON.stringify(planChunk);
  if (!isSameEntry || (await hasUserEdits(git, kept.baseSha, baseSha))) return undefined;
  const { appliedSha } = kept.chunk;
  const chunkFiles = new Set(kept.chunk.changes.map((change) => change.file));
  const paths = (await git.changedFiles(kept.baseSha, appliedSha, PROJECT_PATHSPEC)).filter((p) => chunkFiles.has(p));
  const after = await Promise.all(
    paths.map(async (path) => ({ path, content: await git.tryShowFile(appliedSha, path) })),
  );
  const files = after.flatMap(({ path, content }) => (content === undefined ? [] : [{ path, content }]));
  const deleted = after.filter((file) => file.content === undefined).map((file) => file.path);
  const moved = await git.commitFiles({ base: baseSha, files, deleted, message: `LarkCode: chunk ${chunkId}` });
  return { chunk: { ...kept.chunk, baseSha, appliedSha: moved }, isApproved: kept.approved === true };
}

/**
 * Forgets every kept chunk after chunk `index`: chunk `index` was written afresh or changed, so they no longer fit
 * and their approvals no longer stand.
 */
export async function dropKeptAfter(store: HarnessStore, git: GitHelper, plan: Plan, index: number): Promise<void> {
  for (const later of plan.chunks.slice(index + 1)) await dropKept(store, git, later.id);
}

/** The kept chunks after chunk `index`, in plan order. Reads LarkCode's state only, so a kept chunk may yet turn out stale. */
export async function keptChunksAfter(store: HarnessStore, plan: Plan, index: number): Promise<KeptChunk[]> {
  const kept = await Promise.all(
    plan.chunks.slice(index + 1).map(async (later) => {
      const prefetch = await store.tryReadPrefetch(later.id);
      return prefetch === undefined ? [] : [{ chunkId: later.id, isApproved: prefetch.approved === true }];
    }),
  );
  return kept.flat();
}

async function dropKept(store: HarnessStore, git: GitHelper, chunkId: ChunkId): Promise<void> {
  await store.removePrefetch(chunkId);
  await git.deleteRefs(`${PREFETCH_REF_PREFIX}${chunkId}`);
}

/** The checkpoint label for a look at whether the user has edited the project: each look replaces the last. */
export const EDIT_CHECK_LABEL = "edit-check";

/**
 * Whether the project differs from how it was when the user approved chunk `chunkId`, which they went back to look
 * at: moving on from it then reviews their edits, and the approved chunks kept after it are written again.
 */
export async function changedSinceApproval(git: GitHelper, chunkId: ChunkId): Promise<boolean> {
  const approvedSha = await git.resolveRef(approvalRef(chunkId));
  if (approvedSha === undefined) return true;
  const now = await git.checkpoint(EDIT_CHECK_LABEL, `LarkCode: looking for edits to chunk ${chunkId}`);
  return hasUserEdits(git, approvedSha, now.sha);
}
