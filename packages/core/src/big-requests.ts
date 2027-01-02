import { resolve } from "node:path";
import { t } from "@larkcode/i18n";
import type { ModelProvider } from "@larkcode/providers";
import {
  type BigRequest,
  type BigRequestPlace,
  type ChatAttachment,
  type Cursor,
  isJustInTime,
  MAX_BIG_REQUEST_TITLE,
  type Plan,
  type PlanChunk,
  type Role,
} from "@larkcode/schema";
import { loadChatAttachments, withAttachments } from "./attachments.js";
import { chunkIdAt, smallChangeOf } from "./chunk-plan.js";
import { conversationLanguage } from "./document-language.js";
import { errorMessage, LarkCodeError } from "./errors.js";
import { withFileLock } from "./file-lock.js";
import { moveTo, type SessionOptions } from "./phases.js";
import { draftPlanAddition, withAddition } from "./plan-addition.js";
import { canTakeChunks } from "./queued-fixes.js";
import { assertNotReadOnly } from "./read-only.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";

/** What the user asked for, as the chat passes it on. */
export interface NewBigRequest {
  title: string;
  request: string;
  attachments: readonly ChatAttachment[];
  suggested: BigRequestPlace;
  /** Where the user wants it, when they said so. */
  place: BigRequestPlace | null;
}

/**
 * Where a big request stands: `undecided` (the user has to say where it goes), `drafting`, `failed` or `review` (its
 * change to the plan), `approved` (about to join the plan), or `next-plan` (waiting to be started as its own task).
 */
export type BigRequestState = "undecided" | "drafting" | "failed" | "review" | "approved" | "next-plan";

/** A big request that waits. */
export interface WaitingBigRequest extends BigRequest {
  state: BigRequestState;
}

/** Changes the list of big requests while holding its lock: they are drafted in the background while the user edits. */
export async function updateBigRequests(
  store: HarnessStore,
  change: (requests: readonly BigRequest[]) => BigRequest[],
): Promise<void> {
  await withFileLock(store.path(HARNESS_FILES.bigRequests), async () => {
    const { requests } = await store.readBigRequests();
    await store.writeBigRequests({ requests: change(requests) });
  });
}

/** What a request forgets when it no longer goes into the plan as drafted. */
const UNDRAFTED = { addition: null, feedback: null, isApproved: false, problem: null } as const;

/**
 * Saves a big request the user made while a plan is being delivered, so they never have to send it again. Where it
 * goes is theirs to say (see `placeBigRequest`), unless the plan can't take it: then it is the next plan.
 */
export async function saveBigRequest(projectRoot: string, asked: NewBigRequest): Promise<WaitingBigRequest> {
  const store = new HarnessStore(resolve(projectRoot));
  await assertNotReadOnly(store, t`save a request for later`);
  const request = asked.request.trim();
  if (!request) throw new LarkCodeError(t`Say what to build, so LarkCode can save it.`);
  const title = (asked.title.trim() || (request.split("\n")[0] ?? "")).slice(0, MAX_BIG_REQUEST_TITLE).trim();
  let saved: BigRequest | undefined;
  await updateBigRequests(store, (requests) => {
    const highest = Math.max(0, ...requests.map(({ id }) => Number(id.replace("big-", "")) || 0));
    saved = { ...asked, id: `big-${highest + 1}`, title, request, attachments: [...asked.attachments], ...UNDRAFTED };
    return [...requests, saved];
  });
  if (!saved) throw new Error("saveBigRequest: the list wasn't updated");
  return { ...saved, state: stateOf(saved, await hasOpenPlan(store)) };
}

/** Whether there is a plan that big requests can still join: one with a design, written chunk by chunk. */
async function hasOpenPlan(store: HarnessStore): Promise<boolean> {
  if (!(await store.has(HARNESS_FILES.answerKey)) || !isJustInTime(await store.readAnswerKey())) return false;
  const plan = await store.readPlan();
  return plan.chunks.length > 0 && smallChangeOf(plan) === undefined && (await store.has(HARNESS_FILES.lld));
}

function stateOf(request: BigRequest, hasPlan: boolean): BigRequestState {
  if (!hasPlan || request.place === "next-plan") return "next-plan";
  if (request.place === null) return "undecided";
  if (request.isApproved) return "approved";
  if (request.problem !== null) return "failed";
  return request.addition === null || request.feedback !== null ? "drafting" : "review";
}

/** The big requests that wait, in order. */
export async function bigRequests(projectRoot: string): Promise<WaitingBigRequest[]> {
  const store = new HarnessStore(resolve(projectRoot));
  const { requests } = await store.readBigRequests();
  if (requests.length === 0) return [];
  const hasPlan = await hasOpenPlan(store);
  return requests.map((request) => ({ ...request, state: stateOf(request, hasPlan) }));
}

/** A change the user makes to a big request that waits. */
export type BigRequestChange =
  | { type: "place"; place: BigRequestPlace }
  | { type: "edit"; title: string; request: string }
  | { type: "remove" }
  /** Approves its change to the plan, which joins the plan between two steps (see `addApprovedRequests`). */
  | { type: "approve" }
  /** Asks for a different change to the plan. */
  | { type: "revise"; feedback: string };

/**
 * Makes the user's change to a big request that waits, and returns the request as it was. Only the list changes, so
 * it may run during a step.
 * @throws LarkCodeError when no such request waits, or its change to the plan isn't there to approve or revise.
 */
export async function changeBigRequest(
  projectRoot: string,
  id: string,
  change: BigRequestChange,
): Promise<WaitingBigRequest> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  await assertNotReadOnly(store, t`change a saved request`);
  const hasPlan = await hasOpenPlan(store);
  let found: WaitingBigRequest | undefined;
  await updateBigRequests(store, (requests) =>
    requests.flatMap((request) => {
      if (request.id !== id) return [request];
      found = { ...request, state: stateOf(request, hasPlan) };
      return change.type === "remove" ? [] : [changed(found, change, hasPlan)];
    }),
  );
  if (!found) throw new LarkCodeError(t`That request is no longer waiting.`);
  return found;
}

function changed(
  { state, ...request }: WaitingBigRequest,
  change: Exclude<BigRequestChange, { type: "remove" }>,
  hasPlan: boolean,
): BigRequest {
  switch (change.type) {
    case "place":
      if (change.place === "this-plan" && !hasPlan) {
        throw new LarkCodeError(t`There is no plan to add it to, so it can only be a plan of its own.`);
      }
      return { ...request, place: change.place, ...UNDRAFTED };
    case "edit":
      return { ...request, title: change.title.trim(), request: change.request.trim(), ...UNDRAFTED };
    case "approve":
      if (state !== "review") throw new LarkCodeError(t`Its change to the plan isn't ready to approve.`);
      return { ...request, isApproved: true };
    case "revise":
      if (state !== "review") throw new LarkCodeError(t`Its change to the plan isn't ready to change.`);
      return { ...request, feedback: change.feedback.trim() };
  }
}

/** Forgets what the requests would change in the plan, because that plan is being written again. */
export async function forgetAdditions(store: HarnessStore): Promise<void> {
  if ((await store.readBigRequests()).requests.length === 0) return;
  await updateBigRequests(store, (requests) => requests.map((request) => ({ ...request, ...UNDRAFTED })));
}

/** Keeps every request that hasn't joined the plan as a plan of its own, because that plan is going away. */
export async function keepForNextPlan(store: HarnessStore): Promise<void> {
  if ((await store.readBigRequests()).requests.length === 0) return;
  await updateBigRequests(store, (requests) =>
    requests.map((request) => ({ ...request, ...UNDRAFTED, place: "next-plan" })),
  );
}

/** The first request whose change to the plan is to be drafted, if the plan can take new chunks now. */
export async function nextToDraft(projectRoot: string): Promise<WaitingBigRequest | undefined> {
  const waiting = (await bigRequests(projectRoot)).find(({ state }) => state === "drafting");
  return waiting && (await canTakeChunks(new HarnessStore(resolve(projectRoot)))) ? waiting : undefined;
}

/** Options for `draftBigRequest`. */
export interface DraftBigRequestOptions {
  providerFor: (role: Role) => ModelProvider;
  signal?: AbortSignal;
}

/**
 * Drafts what the first request that waits for it changes in the plan (see `draftPlanAddition`), for the user to review.
 * Changes nothing else, so it can run while the user works on the chunk on show. A failure is kept with the request,
 * which the user can try again. Returns the request drafted, or undefined when none waits.
 * @throws when `signal` aborts.
 */
export async function draftBigRequest(
  projectRoot: string,
  options: DraftBigRequestOptions,
): Promise<BigRequest | undefined> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const waiting = await nextToDraft(root);
  if (!waiting) return undefined;
  const { id, title, feedback, addition: previous } = waiting;
  let result: Pick<BigRequest, "addition" | "feedback" | "problem">;
  try {
    const [spec, lld, plan, config] = await Promise.all([
      store.readText(HARNESS_FILES.spec),
      store.readLld(),
      store.readPlan(),
      store.readConfig(),
    ]);
    const attachments = await loadChatAttachments(root, waiting.attachments);
    const addition = await draftPlanAddition({
      root,
      title,
      request: withAttachments(waiting.request, attachments),
      images: attachments.images,
      spec,
      lld,
      plan,
      budget: config.budget,
      language: conversationLanguage(config),
      ...(previous && feedback !== null ? { revision: { previous, feedback } } : {}),
      ...options,
    });
    result = { addition, feedback: null, problem: null };
  } catch (err) {
    if (options.signal?.aborted) throw err;
    result = { addition: previous, feedback, problem: errorMessage(err) };
  }
  await updateBigRequests(store, (requests) =>
    // The user may have changed their mind meanwhile, and then the draft is for something else.
    requests.map((request) => (request.id === id && isSameAsk(request, waiting) ? { ...request, ...result } : request)),
  );
  return waiting;
}

function isSameAsk(a: BigRequest, b: BigRequest): boolean {
  return a.place === b.place && a.request === b.request && a.feedback === b.feedback;
}

/** What `addApprovedRequests` added to the plan. */
export interface AddedRequest {
  title: string;
  chunks: PlanChunk[];
  /** The chunk they come before, or undefined when they come last. */
  before: PlanChunk | undefined;
}

/**
 * Adds the requests whose change to the plan the user approved: their chunks join the plan, after every approved one,
 * and what they change is added to the HLD and the LLD. When every other chunk is approved already, the session goes on
 * from DONE to the first new one. Steps read the plan when they start and write it when they end, so never call this
 * during one.
 */
export async function addApprovedRequests(projectRoot: string, options: SessionOptions = {}): Promise<AddedRequest[]> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const approved = (await bigRequests(root)).filter(({ state }) => state === "approved");
  if (approved.length === 0 || !(await canTakeChunks(store))) return [];
  const added: AddedRequest[] = [];
  for (const { id, title, request, addition } of approved) {
    if (addition === null) continue;
    const [plan, cursor, spec, lld, config] = await Promise.all([
      store.readPlan(),
      store.readCursor(),
      store.readText(HARNESS_FILES.spec),
      store.readLld(),
      store.readConfig(),
    ]);
    const language = conversationLanguage(config);
    const merged = withChunks(plan, cursor, addition.chunks, addition.before);
    await store.writeText(HARNESS_FILES.spec, withAddition(spec, title, addition.hld, { request, language }));
    await store.writeText(HARNESS_FILES.lld, withAddition(lld, title, addition.lld, { language }));
    if (merged) {
      await store.writePlan(merged.plan);
      added.push({ title, chunks: merged.added, before: merged.before });
    }
    const chunks = (merged?.plan ?? plan).chunks;
    // The session's own chunk isn't written yet at GENERATE_CHUNK, so a new one may come before it.
    const isFirstNew = cursor.phase === "GENERATE_CHUNK" && merged?.before?.id === cursor.chunkId;
    const upNext =
      cursor.phase === "DONE" ? chunks.find((c) => c.status === "pending") : isFirstNew ? merged?.added[0] : undefined;
    if (upNext)
      await moveTo(store, cursor, "GENERATE_CHUNK", { now: options.now ?? (() => new Date()), chunkId: upNext.id });
    await updateBigRequests(store, (requests) => requests.filter((r) => r.id !== id));
  }
  return added;
}

/** `plan` with the new `chunks` in it, or undefined when they are there already, added just before a crash. */
function withChunks(
  plan: Plan,
  cursor: Cursor,
  chunks: readonly PlanChunk[],
  beforeId: string | null,
): { plan: Plan; added: PlanChunk[]; before: PlanChunk | undefined } | undefined {
  const isThere = (chunk: PlanChunk) => plan.chunks.some((c) => c.title === chunk.title && c.intent === chunk.intent);
  if (chunks.every(isThere)) return undefined;
  const highest = Math.max(0, ...plan.chunks.map((chunk) => Number(chunk.id)));
  const ids = new Map(chunks.map((chunk, i) => [chunk.id, chunkIdAt(highest + i)]));
  const added = chunks.map((chunk) => ({
    ...chunk,
    id: ids.get(chunk.id) ?? chunk.id,
    dependsOn: chunk.dependsOn.flatMap((dep) => ids.get(dep) ?? []),
  }));
  const current = plan.chunks.findIndex((chunk) => chunk.id === cursor.chunkId);
  // Never before the chunk the user is on, nor before one they approved and went back from.
  const first = Math.max(
    cursor.phase === "GENERATE_CHUNK" ? current : current + 1,
    plan.chunks.findLastIndex((chunk) => chunk.status === "approved") + 1,
  );
  const wanted = beforeId === null ? -1 : plan.chunks.findIndex((chunk) => chunk.id === beforeId);
  const at = wanted === -1 || cursor.phase === "DONE" ? plan.chunks.length : Math.max(wanted, first);
  return {
    plan: { chunks: [...plan.chunks.slice(0, at), ...added, ...plan.chunks.slice(at)] },
    added,
    before: plan.chunks[at],
  };
}

/** Whether any request waits that `addApprovedRequests` would add now. */
export async function hasApprovedRequests(projectRoot: string): Promise<boolean> {
  const store = new HarnessStore(resolve(projectRoot));
  return (await bigRequests(projectRoot)).some(({ state }) => state === "approved") && (await canTakeChunks(store));
}
