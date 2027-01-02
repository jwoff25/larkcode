import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import {
  type Cursor,
  type FixPlace,
  isJustInTime,
  type Plan,
  type PlanChunk,
  type PlannedFix,
  type QueuedFix,
  type Role,
  type SmallChange,
} from "@larkcode/schema";
import { QUEUE_FIX_PHASES } from "./chat-state.js";
import { chunkIdAt } from "./chunk-plan.js";
import { LarkCodeError } from "./errors.js";
import { withFileLock } from "./file-lock.js";
import { planFix } from "./fix-plan.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { assertNotReadOnly, isReadOnly } from "./read-only.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** A fix the user asked for in the chat that has nothing to do with the chunk on show. */
export interface FixRequest {
  /** What the user said, and what the chat found out about it. */
  request: string;
  /** The chat's read of it, when it sized the change up. */
  change: SmallChange | undefined;
  estimatedLines: number;
  /** Where the user wants it, when they said so. */
  place?: FixPlace;
}

/** A fix that waits to join the plan. */
export interface WaitingFix extends QueuedFix {
  /** True when the user has to say where it goes: they haven't yet, and the plan has other chunks left to deliver. */
  asksPlace: boolean;
}

/** Most characters of a request used as a title, when the chat didn't give the fix one. */
const MAX_TITLE = 80;

/** Changes the queue while holding its lock: fixes are planned in the background while the user asks for more. */
export async function updateQueuedFixes(
  store: HarnessStore,
  change: (fixes: readonly QueuedFix[]) => QueuedFix[],
): Promise<void> {
  await withFileLock(store.path(HARNESS_FILES.queuedFixes), async () => {
    const { fixes } = await store.readQueuedFixes();
    await store.writeQueuedFixes({ fixes: change(fixes) });
  });
}

/** Forgets every fix that waits, when the user starts over from a blank request. */
export async function clearQueuedFixes(store: HarnessStore): Promise<void> {
  if ((await store.readQueuedFixes()).fixes.length > 0) await updateQueuedFixes(store, () => []);
}

/**
 * Puts a fix in the queue to become a chunk of its own. The chunk on show and the session stay as they are:
 * `planQueuedFix` then plans the fix in the background, and `addPlannedFixes` adds it where the user wants it.
 * @throws LarkCodeError when no chunks are being delivered, or the plan's code was written ahead of time.
 */
export async function queueFix(
  projectRoot: string,
  { request, change, estimatedLines, place }: FixRequest,
): Promise<QueuedFix> {
  const store = new HarnessStore(resolve(projectRoot));
  await assertNotReadOnly(store, t`add a fix to the plan`);
  requirePhase(await store.readCursor(), QUEUE_FIX_PHASES, t`add a fix to the plan`);
  if (!isJustInTime(await store.readAnswerKey())) {
    throw new LarkCodeError(t`This plan's code was written ahead of time, so it can't take a new chunk.`);
  }
  const asked = request.trim();
  if (!asked) throw new LarkCodeError(t`Say what to fix, so LarkCode can plan it.`);
  const plan = await store.readPlan();
  const details = { title: change?.title.trim() || titleFrom(asked), request: asked, change: change ?? null };
  let queued: QueuedFix | undefined;
  await updateQueuedFixes(store, (fixes) => {
    queued = { id: nextFixId(plan, fixes), ...details, estimatedLines, place: place ?? null, planned: null };
    return [...fixes, queued];
  });
  if (!queued) throw new Error("queueFix: the queue wasn't updated");
  return queued;
}

/** A title from the request: its first line, cut between words when it is long. */
function titleFrom(request: string): string {
  const line = request.split("\n")[0]?.trim() ?? "";
  if (line.length <= MAX_TITLE) return line;
  return `${line.slice(0, MAX_TITLE).replace(/\s+\S*$/, "")}…`;
}

function nextFixId(plan: Plan, fixes: readonly QueuedFix[]): string {
  const used = [...fixes.map((fix) => fix.id), ...plan.chunks.flatMap((chunk) => chunk.addedFix?.id ?? [])];
  return `fix-${Math.max(0, ...used.map((id) => Number(id.replace("fix-", "")) || 0)) + 1}`;
}

/** Whether the plan can take new chunks now: its chunks are being delivered, or were just all approved. */
export async function canTakeChunks(store: HarnessStore): Promise<boolean> {
  const { phase } = await store.readCursor();
  if (phase !== "DONE" && !QUEUE_FIX_PHASES.includes(phase)) return false;
  return !(await isReadOnly(store)) && isJustInTime(await store.readAnswerKey());
}

/** Whether the plan has chunks left to deliver besides the one the session is on. */
function hasChunksLeft(plan: Plan, cursor: Cursor): boolean {
  const current = plan.chunks.findIndex((chunk) => chunk.id === cursor.chunkId);
  // Before its code is written, the session's own chunk is still to come too.
  const first = cursor.phase === "GENERATE_CHUNK" ? current : current + 1;
  return cursor.phase !== "DONE" && plan.chunks.slice(first).some((chunk) => chunk.status === "pending");
}

/** The fixes waiting to join the plan, in order; none while the plan can't take them (see `queueFix`). */
export async function waitingFixes(projectRoot: string): Promise<WaitingFix[]> {
  const store = new HarnessStore(resolve(projectRoot));
  const { fixes } = await store.readQueuedFixes();
  if (fixes.length === 0 || !(await canTakeChunks(store))) return [];
  const isPlaceOpen = hasChunksLeft(await store.readPlan(), await store.readCursor());
  return fixes.map((fix) => ({ ...fix, asksPlace: fix.place === null && isPlaceOpen }));
}

/** The fixes `addPlannedFixes` would add now: planned, and with a place. Those for the same place keep their order. */
export function readyFixes(waiting: readonly WaitingFix[]): WaitingFix[] {
  const placed = waiting.filter((fix) => !fix.asksPlace);
  return (["next", "last"] as const).flatMap((place) => {
    const fixes = placed.filter((fix) => (fix.place ?? "last") === place);
    const firstUnplanned = fixes.findIndex(({ planned }) => planned === null);
    return firstUnplanned === -1 ? fixes : fixes.slice(0, firstUnplanned);
  });
}

/**
 * Saves where the user wants a fix: `id` is its id in the queue, or its chunk's when it is in the plan already and
 * not written yet, which puts it back in the queue to join the plan at its new place. Returns its title.
 * @throws LarkCodeError when no such fix waits.
 */
export async function placeFix(projectRoot: string, id: string, place: FixPlace): Promise<string> {
  const store = new HarnessStore(resolve(projectRoot));
  await assertNotReadOnly(store, t`move a fix`);
  const [plan, cursor, { fixes }] = await Promise.all([store.readPlan(), store.readCursor(), store.readQueuedFixes()]);
  const queued = fixes.find((fix) => fix.id === id);
  if (queued) {
    await updateQueuedFixes(store, (current) => current.map((fix) => (fix.id === id ? { ...fix, place } : fix)));
    return queued.title;
  }
  const chunk = addedFixWaiting(plan, cursor, id);
  if (!chunk?.addedFix) throw new LarkCodeError(t`That fix is no longer waiting.`);
  const { id: _id, ...planned } = chunk;
  const moved: QueuedFix = {
    id: nextFixId(plan, fixes),
    title: chunk.title,
    request: chunk.addedFix.request,
    change: null,
    estimatedLines: chunk.estLines,
    place,
    planned: [planned],
  };
  // Its own id from here on, as another chunk of the same request may stay where it is.
  moved.planned = [{ ...planned, addedFix: { ...chunk.addedFix, id: moved.id } }];
  await updateQueuedFixes(store, (current) => [...current, moved]);
  await removeFromPlan(store, plan, chunk);
  return chunk.title;
}

/** The chunk `id` when it is an added fix that isn't written for the user yet. */
function addedFixWaiting(plan: Plan, cursor: Cursor, id: string): PlanChunk | undefined {
  if (cursor.chunkId === id) return undefined;
  return plan.chunks.find((chunk) => chunk.id === id && chunk.addedFix && chunk.status === "pending");
}

async function removeFromPlan(store: HarnessStore, plan: Plan, chunk: PlanChunk): Promise<void> {
  await store.writePlan({ chunks: plan.chunks.filter((c) => c !== chunk) });
  await store.removePrefetch(chunk.id);
}

/** Options for `planQueuedFix`. */
export interface PlanQueuedFixOptions {
  providerFor: (role: Role) => ModelProvider;
  signal?: AbortSignal;
}

/**
 * Has the chunker plan the first fix in the queue that isn't planned yet, with one short model call, and keeps the
 * result with it. Changes nothing else, so it can run while the user works on the chunk on show. When the model
 * fails, the fix is planned from the chat's own read of it, so it is never lost. Returns false when none is waiting.
 * @throws when `signal` aborts.
 */
export async function planQueuedFix(projectRoot: string, options: PlanQueuedFixOptions): Promise<boolean> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const fix = (await waitingFixes(root)).find(({ planned }) => planned === null);
  if (!fix) return false;
  const planned = await planFix({ root, plan: await store.readPlan(), fix, ...options });
  await updateQueuedFixes(store, (fixes) => fixes.map((f) => (f.id === fix.id ? { ...f, planned } : f)));
  return true;
}

/** What `addPlannedFixes` added to the plan. */
export interface AddedFixes {
  /** The chunks that come next, in order. */
  next: PlanChunk[];
  /** The chunks that come after every other one, in order. */
  last: PlanChunk[];
}

/**
 * Adds the fixes that are ready (see `readyFixes`) to the plan, and returns their chunks. Those for "next" go right
 * after the chunk the session is on, or before it while its code isn't written yet, and the session then goes to them
 * first. When every other chunk is approved already, the session goes on from DONE to the first fix. Steps read the plan
 * when they start and write it when they end, so never call this during one.
 */
export async function addPlannedFixes(projectRoot: string, options: SessionOptions = {}): Promise<AddedFixes> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const ready = readyFixes(await waitingFixes(root));
  if (ready.length === 0) return { next: [], last: [] };

  const [plan, cursor] = await Promise.all([store.readPlan(), store.readCursor()]);
  // One that is in the plan already was added just before a crash, and only has to leave the queue.
  const known = new Set(plan.chunks.flatMap((chunk) => chunk.addedFix?.id ?? []));
  let highest = Math.max(0, ...plan.chunks.map((chunk) => Number(chunk.id)));
  const chunksFor = (isWanted: (fix: WaitingFix) => boolean): PlanChunk[] =>
    ready
      .filter((fix) => isWanted(fix) && !known.has(fix.id))
      .flatMap(({ planned }) => planned ?? [])
      .map((planned) => ({ id: chunkIdAt(highest++), ...planned }));
  const next = chunksFor((fix) => fix.place === "next");
  const last = chunksFor((fix) => fix.place !== "next");

  const isUnwritten = cursor.phase === "GENERATE_CHUNK";
  const current = plan.chunks.findIndex((chunk) => chunk.id === cursor.chunkId);
  const at = cursor.phase === "DONE" || current === -1 ? plan.chunks.length : isUnwritten ? current : current + 1;
  const chunks = [...plan.chunks.slice(0, at), ...next, ...plan.chunks.slice(at), ...last];
  if (next.length + last.length > 0) await store.writePlan({ chunks });
  const upNext =
    cursor.phase === "DONE"
      ? chunks.find((chunk) => chunk.addedFix && chunk.status === "pending")
      : isUnwritten
        ? next[0]
        : undefined;
  if (upNext)
    await moveTo(store, cursor, "GENERATE_CHUNK", { now: options.now ?? (() => new Date()), chunkId: upNext.id });
  const taken = new Set(ready.map(({ id }) => id));
  await updateQueuedFixes(store, (fixes) => fixes.filter((fix) => !taken.has(fix.id)));
  return { next, last };
}

/**
 * Takes a fix out of the queue or the plan, because the user wants it in the chunk on show after all. `id` is its id
 * in the queue, or its chunk's. Returns its title, or undefined when no such fix is waiting. Like `addPlannedFixes`,
 * it may change the plan, so it runs as part of a step.
 */
export async function withdrawFix(projectRoot: string, id: string): Promise<string | undefined> {
  const store = new HarnessStore(resolve(projectRoot));
  const [plan, cursor, { fixes }] = await Promise.all([store.readPlan(), store.readCursor(), store.readQueuedFixes()]);
  const queued = fixes.find((fix) => fix.id === id);
  if (queued) {
    await updateQueuedFixes(store, (current) => current.filter((fix) => fix.id !== id));
    return queued.title;
  }
  const chunk = addedFixWaiting(plan, cursor, id);
  if (!chunk) return undefined;
  await removeFromPlan(store, plan, chunk);
  return chunk.title;
}

/**
 * Puts the fixes that were added to the plan back at the front of the queue, before the plan is written again or
 * scrapped: the user asked for them on their own, so they join whatever plan comes next.
 */
export async function requeueAddedFixes(store: HarnessStore): Promise<void> {
  const plan = await store.readPlan();
  const back = new Map<string, QueuedFix>();
  for (const { id: _chunkId, ...chunk } of plan.chunks) {
    if (!chunk.addedFix) continue;
    const { id, request } = chunk.addedFix;
    const planned: PlannedFix = { ...chunk, status: "pending", attempts: [] };
    const fix = back.get(id) ?? {
      id,
      title: chunk.title,
      request,
      change: null,
      estimatedLines: 0,
      place: "last" as const,
      planned: [],
    };
    back.set(id, {
      ...fix,
      estimatedLines: fix.estimatedLines + chunk.estLines,
      planned: [...(fix.planned ?? []), planned],
    });
  }
  if (back.size === 0) return;
  await updateQueuedFixes(store, (fixes) => [...back.values(), ...fixes.filter((fix) => !back.has(fix.id))]);
  await store.writePlan({ chunks: plan.chunks.filter((chunk) => !chunk.addedFix) });
}
