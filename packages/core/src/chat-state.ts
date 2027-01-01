import {
  type BigRequestPlace,
  type Config,
  type Cursor,
  chunkName,
  type FixPlace,
  isJustInTime,
  type ManualTestMode,
  manualTestMode,
  type Phase,
  type Plan,
  type QueuedFix,
  type QuizMode,
} from "@larkcode/schema";
import { z } from "zod";
import { type BigRequestState, bigRequests } from "./big-requests.js";
import { smallChangeOf } from "./chunk-plan.js";
import { hasErrorCode } from "./errors.js";
import { phaseSummary, uiNextStepHint } from "./phases.js";
import { HARNESS_FILES, type HarnessStore } from "./store.js";

/**
 * What the chat can do to the session itself, as tools the planner picks from: every button in the app has one, so
 * the user never has to leave the chat to move the session. Code decides which of them are possible at each moment
 * (`checkSessionAction`); the planner is told, and anything else is refused before it runs.
 */
export const SessionActionSchema = z.enum([
  "approve",
  "reject",
  "fix-chunk",
  "queue-fix",
  "fix-next",
  "fix-last",
  "queue-plan",
  "add-to-plan",
  "plan-later",
  "approve-addition",
  "change-addition",
  "drop-request",
  "start-next-plan",
  "back",
  "go-to-chunk",
  "restart-plan",
  "restart-spec",
  "start-fresh",
  "draft-hld",
  "one-chunk",
  "split-chunks",
  "write-lld",
  "next-chunk",
  "take-quiz",
  "skip-quiz",
  "manual-tests",
  "skip-manual-tests",
  "reexplain",
  "update-lld",
]);
export type SessionAction = z.infer<typeof SessionActionSchema>;

/** What each session action does, for the planner's prompt. */
export const SESSION_ACTION_HELP: Readonly<Record<SessionAction, string>> = {
  approve: "approve what is on show (the HLD, which also writes the LLD; the LLD, an LLD update, or the chunk)",
  reject:
    "reject the chunk on show for a different approach, or keep the old LLD instead of a proposed update; note is the reason",
  "fix-chunk":
    "fix a problem the user found in the chunk on show (an error, something that doesn't work when they try it, a small " +
    "fix they ask for), even when the fix is in an earlier chunk's file: the chunk is written again with the same " +
    "approach plus the fix and shown again; note is the problem and the fix. When the user wants a fix that waits as " +
    "its own chunk done in the chunk on show instead, chunkId is that fix's id from the facts",
  "queue-fix":
    "plan a small fix that has nothing to do with the chunk on show as a chunk of its own, in the background; the " +
    "chunk on show stays as it is, and the app asks the user whether the fix comes next or last. note is the problem and " +
    'what you found out; also fill in change and estimatedLines. chunkId is "next" or "last" when the user already said ' +
    "which, otherwise null",
  "fix-next": "make a fix that waits the next chunk; chunkId is the fix's id from the facts",
  "fix-last": "make a fix that waits the last chunk; chunkId is the fix's id from the facts",
  "queue-plan":
    "save a big change the user asks for while a task is under way, so they never have to ask again; the app asks them " +
    "whether it joins the plan being delivered or becomes the next plan, unless they said. Fill in bigRequest. note is " +
    "null, or the whole request in the user's words when their message doesn't say it by itself (it points to " +
    "something said earlier)",
  "add-to-plan":
    "put a big request that waits into the plan being delivered: its change to the HLD, the LLD and the chunks is " +
    "drafted in the background for the user to review; approved chunks stay approved. chunkId is the request's id from the facts",
  "plan-later": "make a big request that waits a plan of its own, after this one; chunkId is the request's id",
  "approve-addition":
    "approve the drafted change to the plan for a big request, which adds its chunks; only when the user clearly means " +
    "that and not the chunk on show. chunkId is the request's id",
  "change-addition":
    "draft the change to the plan for a big request again with what the user wants different; chunkId is the request's " +
    "id and note is what to change",
  "drop-request": "forget a big request that waits, when the user no longer wants it; chunkId is the request's id",
  "start-next-plan":
    "start the plan for a big request that waits, once the task is finished: writes its HLD, and it replaces the " +
    "finished plan. chunkId is the request's id, or null for the first",
  back: "undo the chunk on show and reopen the one before (from an approved HLD it goes back to the HLD's review)",
  "go-to-chunk": "go back to an earlier chunk and continue from there; chunkId is its id from the LLD",
  "restart-plan":
    "scrap the delivered chunks and review the LLD again; with a note (what the new LLD should be), a new LLD is written",
  "restart-spec":
    "go back to the HLD to revise it: scraps the LLD and any chunks; note is what to change in the HLD, if the user said",
  "start-fresh":
    "scrap the whole task, HLD included, and start from a blank request; note is the new request, if given",
  "draft-hld":
    "write the High Level Design for the requests waiting for a plan (all of them, folded together); note is anything the user added",
  "one-chunk":
    "do the requests waiting to be started in one chunk, with no design or plan; note is anything the user added",
  "split-chunks":
    "do the requests waiting to be started in chunks split by feature, with no design to review; note is anything the user added",
  "write-lld": "write the Low Level Design (the chunk plan) from the approved HLD",
  "next-chunk": "write and show the next chunk",
  "take-quiz": "write the quiz on the chunk on show",
  "skip-quiz": "skip the quiz on the chunk on show",
  "manual-tests": "write the manual tests for the chunk on show",
  "skip-manual-tests": "skip the manual tests for the chunk on show",
  reexplain: "explain the chunk on show again, another way; note is what to focus on, if the user said",
  "update-lld": "write the update to the rest of the LLD after the user changed direction",
};

/** The short name of each action, for "I can't ... right now". */
const ACTION_NAMES: Readonly<Record<SessionAction, string>> = {
  approve: "approve anything",
  reject: "reject anything",
  "fix-chunk": "fix the chunk",
  "queue-fix": "add a fix as its own chunk",
  "fix-next": "make a fix the next chunk",
  "fix-last": "make a fix the last chunk",
  "queue-plan": "save that for later",
  "add-to-plan": "add that to the plan",
  "plan-later": "make that the next plan",
  "approve-addition": "approve that change to the plan",
  "change-addition": "change what is added to the plan",
  "drop-request": "forget a request",
  "start-next-plan": "start the next plan",
  back: "go back",
  "go-to-chunk": "go back to that chunk",
  "restart-plan": "start over from the LLD",
  "restart-spec": "go back to the HLD",
  "start-fresh": "start a new task",
  "draft-hld": "write an HLD",
  "one-chunk": "do it in one chunk",
  "split-chunks": "split it into chunks",
  "write-lld": "write the LLD",
  "next-chunk": "show the next chunk",
  "take-quiz": "start a quiz",
  "skip-quiz": "skip the quiz",
  "manual-tests": "write manual tests",
  "skip-manual-tests": "skip the manual tests",
  reexplain: "explain the chunk again",
  "update-lld": "update the LLD",
};

/** Where a design stands: not written, written and waiting for review, or approved. */
export type DesignStatus = "none" | "review" | "approved";

/**
 * The session as code knows it, read from LarkCode's state: what exists and what is on show. Prompts are given these as
 * facts, so the models never have to work the state out from the conversation (and never get it wrong).
 */
export interface SessionFacts {
  phase: Phase;
  hld: { status: DesignStatus; title: string | null };
  lld: { status: DesignStatus; chunkCount: number };
  /** Whether the task is a small change, done in one chunk with no HLD or LLD to go back to (see `startSmallChange`). */
  isSmallChange: boolean;
  /** The chunks approved so far. */
  approvedChunks: number;
  /** The chunk the session is on, if any: on show, being written, or rejected. */
  currentChunk: { id: string; title: string; position: number; intent: string; files: readonly string[] } | null;
  /** True when each chunk's code is written as the user reaches it, so a chunk can be added to the plan. */
  isJustInTime: boolean;
  /** Fixes that wait as chunks of their own: not planned yet, or in the plan and not written yet. */
  waitingFixes: readonly { id: string; title: string; place: FixPlace | null }[];
  /** Big requests that wait to join the plan or to become the next one (see `saveBigRequest`). */
  bigRequests: readonly { id: string; title: string; state: BigRequestState; suggested: BigRequestPlace }[];
  /** True when that chunk is in the user's files waiting for them (quiz, manual tests, decision or review). */
  isChunkOnShow: boolean;
  quizMode: QuizMode;
  manualTestMode: ManualTestMode;
  /** Requests the user made that no HLD covers yet, oldest first (see `pendingRequests`). */
  pendingRequests: readonly string[];
}

const HLD_REVIEW_PHASES: readonly Phase[] = ["SPEC_REVIEW"];
const BEFORE_HLD_PHASES: readonly Phase[] = ["INIT", "SPEC"];
const BEFORE_LLD_PHASES: readonly Phase[] = ["INIT", "SPEC", "SPEC_REVIEW", "ANSWER_KEY", "PLAN"];
/** Phases with no task under way, where new work starts at once. */
const CHAT_IDLE: readonly Phase[] = ["INIT", "SPEC", "DONE"];
const CHUNK_ON_SHOW_PHASES: readonly Phase[] = ["QUIZ", "VERIFY", "AWAIT_DECISION", "RECONCILE"];
/** Phases where a fix can be queued: chunks are being delivered and no change to the plan itself is under way. */
export const QUEUE_FIX_PHASES: readonly Phase[] = [
  "GENERATE_CHUNK",
  "ALTERNATIVE",
  "PRESENT",
  "QUIZ",
  "VERIFY",
  "AWAIT_DECISION",
  "RECONCILE",
];
/** Phases where the LLD is approved and its chunks are being delivered. */
const DELIVERY_PHASES: readonly Phase[] = [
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

/** Reads `SessionFacts` from LarkCode's state. `pendingRequests` comes from the chat (see `pendingRequests`). */
export async function readSessionFacts(
  store: HarnessStore,
  pendingRequests: readonly string[] = [],
): Promise<SessionFacts> {
  const [cursor, config, plan, queued, big, isPlanJustInTime, spec] = await Promise.all([
    store.readCursor(),
    store.readConfig(),
    store.readPlan(),
    store.readQueuedFixes(),
    bigRequests(store.projectRoot),
    store.has(HARNESS_FILES.answerKey).then(async (has) => has && isJustInTime(await store.readAnswerKey())),
    store.readText(HARNESS_FILES.spec).catch((err: unknown) => {
      if (hasErrorCode(err, "ENOENT")) return "";
      throw err;
    }),
  ]);
  return sessionFacts(cursor, config, plan, spec, pendingRequests, {
    isJustInTime: isPlanJustInTime,
    queuedFixes: queued.fixes,
    bigRequests: big,
  });
}

/** `SessionFacts` from what LarkCode's state holds. */
export function sessionFacts(
  cursor: Cursor,
  config: Config,
  plan: Plan,
  spec: string,
  pendingRequests: readonly string[],
  adding: {
    isJustInTime: boolean;
    queuedFixes: readonly Pick<QueuedFix, "id" | "title" | "place">[];
    bigRequests: SessionFacts["bigRequests"];
  } = { isJustInTime: false, queuedFixes: [], bigRequests: [] },
): SessionFacts {
  const { phase } = cursor;
  const hldStatus: DesignStatus = BEFORE_HLD_PHASES.includes(phase)
    ? "none"
    : HLD_REVIEW_PHASES.includes(phase)
      ? "review"
      : "approved";
  const lldStatus: DesignStatus = BEFORE_LLD_PHASES.includes(phase)
    ? "none"
    : phase === "PLAN_REVIEW"
      ? "review"
      : "approved";
  const index = cursor.chunkId === null ? -1 : plan.chunks.findIndex((c) => c.id === cursor.chunkId);
  const current = plan.chunks[index];
  return {
    phase,
    hld: { status: hldStatus, title: hldStatus === "none" ? null : specTitle(spec) },
    lld: { status: lldStatus, chunkCount: lldStatus === "none" ? 0 : plan.chunks.length },
    isSmallChange: smallChangeOf(plan) !== undefined,
    approvedChunks: plan.chunks.filter((c) => c.status === "approved").length,
    currentChunk:
      current && DELIVERY_PHASES.includes(phase) && phase !== "DONE"
        ? {
            id: current.id,
            title: chunkName(plan, current.id),
            position: index + 1,
            intent: current.intent,
            files: current.files,
          }
        : null,
    isJustInTime: adding.isJustInTime,
    waitingFixes: [
      ...plan.chunks
        .filter((c, i) => c.addedFix && c.status === "pending" && i !== index)
        .map(({ id, title }) => ({
          id,
          title,
          place: plan.chunks[index + 1]?.id === id ? ("next" as const) : ("last" as const),
        })),
      ...adding.queuedFixes.map(({ id, title, place }) => ({ id, title, place })),
    ],
    bigRequests: adding.bigRequests.map(({ id, title, state, suggested }) => ({ id, title, state, suggested })),
    isChunkOnShow: CHUNK_ON_SHOW_PHASES.includes(phase),
    quizMode: config.quiz.mode,
    manualTestMode: manualTestMode(config),
    pendingRequests,
  };
}

/** The spec's title: its first `# ` heading. */
function specTitle(spec: string): string | null {
  const heading = /^#\s+(.+)$/m.exec(spec);
  return heading?.[1]?.trim() || null;
}

/**
 * The facts as prompt text, for the chat's models. They come from LarkCode's files, so the prompt tells the model they
 * outrank anything the conversation says.
 */
export function renderSessionFacts(facts: SessionFacts): string {
  const lines = [
    "Facts about the session, read from LarkCode's own files just now. They are always right: if the conversation " +
      "(your own earlier replies included) says otherwise, the conversation is out of date. Never contradict them; " +
      "when an earlier reply was wrong, say so plainly.",
    `- Where things stand: ${capitalize(phaseSummary(facts.phase))} (phase ${facts.phase})`,
    ...(facts.isSmallChange
      ? ["- The task is a small change, done in one chunk: it has no HLD and no LLD, and needs none."]
      : [`- High Level Design (HLD): ${hldLine(facts)}`, `- Low Level Design (LLD): ${lldLine(facts)}`]),
  ];
  if (facts.lld.status === "approved") {
    lines.push(`- Chunks approved: ${facts.approvedChunks} of ${facts.lld.chunkCount}.`);
  }
  if (facts.currentChunk) {
    const { id, title, position, intent, files } = facts.currentChunk;
    lines.push(
      `- Current chunk: ${id} "${title}" (${position} of ${facts.lld.chunkCount}), ${facts.isChunkOnShow ? "in the user's files and waiting for them" : "not in the user's files yet"}. What it does: ${oneLine(intent)} Files it changes: ${files.join(", ") || "not known yet"}.`,
    );
  }
  if (facts.waitingFixes.length > 0) {
    lines.push(
      "- Fixes waiting as chunks of their own:",
      ...facts.waitingFixes.map(
        ({ id, title, place }) =>
          `  - ${id} "${oneLine(title)}" (${place ?? "the user hasn't said yet whether it comes next or last"})`,
      ),
    );
  }
  if (facts.bigRequests.length > 0) {
    lines.push(
      "- Big requests waiting (saved, so the user never has to send them again):",
      ...facts.bigRequests.map(
        ({ id, title, state }) => `  - ${id} "${oneLine(title)}" (${BIG_REQUEST_STATES[state]})`,
      ),
    );
  }
  lines.push(`- Quizzes: ${facts.quizMode}. Manual tests: ${facts.manualTestMode}.`);
  if (facts.pendingRequests.length > 0) {
    lines.push(
      "- Requests waiting to be started (asked for, but not begun; all of them are done together):",
      ...facts.pendingRequests.map((request, i) => `  ${i + 1}. ${oneLine(request)}`),
    );
  }
  lines.push(`- Next step for the user: ${uiNextStepHint(facts.phase)}`);
  return lines.join("\n");
}

const BIG_REQUEST_STATES: Readonly<Record<BigRequestState, string>> = {
  undecided: "the user hasn't said yet whether it joins this plan or becomes the next one",
  drafting: "its change to this plan is being drafted",
  failed: "drafting its change to this plan failed; add-to-plan tries again",
  review: "its change to this plan waits for the user's review in the Plan tab",
  approved: "approved, about to join this plan",
  "next-plan": "up next as a plan of its own",
};

function hldLine(facts: SessionFacts): string {
  const title = facts.hld.title ? ` "${facts.hld.title}"` : "";
  switch (facts.hld.status) {
    case "none":
      return "none written yet.";
    case "review":
      return `written${title}, waiting for the user's review (shown in the Plan tab).`;
    case "approved":
      return `written${title} and approved (shown in the Plan tab).`;
  }
}

function lldLine(facts: SessionFacts): string {
  const count = `${facts.lld.chunkCount} chunk${facts.lld.chunkCount === 1 ? "" : "s"}`;
  switch (facts.lld.status) {
    case "none":
      return "none written yet.";
    case "review":
      return `written (${count}), waiting for the user's review (shown in the Plan tab).`;
    case "approved":
      return `written (${count}) and approved.`;
  }
}

/**
 * Whether `action` can run now, decided by code from the session's facts, so a model can never move the session
 * somewhere it can't go (manual tests before there is a chunk, approving an LLD that isn't written, ...). Returns null
 * when it can, else why not, in words for the chat.
 */
export function checkSessionAction(action: SessionAction, facts: SessionFacts): string | null {
  const { phase } = facts;
  const why = (reason: string) => `I can't ${ACTION_NAMES[action]} right now: ${reason}`;
  switch (action) {
    case "approve":
      if (["SPEC_REVIEW", "PLAN_REVIEW", "REPLAN_REVIEW", "VERIFY", "AWAIT_DECISION", "RECONCILE"].includes(phase)) {
        return null;
      }
      if (phase === "QUIZ") {
        if (facts.quizMode === "gated") return why("this project requires the quiz before a chunk is approved.");
        if (facts.manualTestMode === "gated") {
          return why("this chunk has manual tests to check off after its quiz, so take or skip the quiz first.");
        }
        return null;
      }
      return why(nothingOnShow(facts));
    case "reject":
      if (["QUIZ", "VERIFY", "AWAIT_DECISION", "REPLAN_REVIEW"].includes(phase)) return null;
      if (phase === "SPEC_REVIEW" || phase === "PLAN_REVIEW") {
        return why(`the ${phase === "SPEC_REVIEW" ? "HLD" : "LLD"} is under review; tell me what to change instead.`);
      }
      return why(nothingOnShow(facts));
    case "back":
      if (facts.hld.status === "approved") return null;
      return why(
        phase === "SPEC_REVIEW"
          ? "the HLD's review is the first step of the task. Tell me what to change in it, or start a new task."
          : phaseSummary(phase),
      );
    case "go-to-chunk":
      if (DELIVERY_PHASES.includes(phase) && facts.approvedChunks > 0) return null;
      return why(facts.lld.status === "approved" ? "no chunk has been approved yet." : noChunkYet(facts));
    case "restart-plan":
      if (phase === "PLAN_REVIEW" || DELIVERY_PHASES.includes(phase)) return null;
      return why(noLldYet(facts));
    case "restart-spec":
      if (facts.hld.status === "approved") return null;
      return why(
        facts.hld.status === "review"
          ? "the HLD is already under review. Tell me what to change in it."
          : "no HLD has been written yet.",
      );
    case "start-fresh":
      if (phase !== "INIT" && phase !== "SPEC") return null;
      return why("no task is under way, so there is nothing to clear. Describe what to build.");
    case "draft-hld":
    case "one-chunk":
    case "split-chunks":
      if (phase !== "SPEC" && phase !== "DONE") {
        return why(`a task is under way: ${phaseSummary(phase)} Finish it or start over first.`);
      }
      return facts.pendingRequests.length > 0
        ? null
        : why("there's no request waiting to be started. Describe what to build.");
    case "write-lld":
      if (phase === "ANSWER_KEY" || phase === "PLAN") return null;
      if (facts.lld.status === "review") return why("the LLD is already written and waiting for your review.");
      if (facts.lld.status === "approved") return why("the LLD is already written and approved.");
      return why(
        facts.hld.status === "review"
          ? "the HLD has to be approved before the LLD can be written."
          : "there is no HLD to write it from yet.",
      );
    case "next-chunk":
      if (phase === "GENERATE_CHUNK" || phase === "PRESENT" || phase === "ALTERNATIVE") return null;
      if (facts.isChunkOnShow) return why("a chunk is already on show; approve, reject or go back from it first.");
      return why(phase === "DONE" ? "every chunk is approved." : noChunkYet(facts));
    case "take-quiz":
    case "skip-quiz":
      if (phase !== "QUIZ") {
        return why(facts.isChunkOnShow ? "the chunk on show is past its quiz." : noChunkOnShow(facts));
      }
      if (action === "take-quiz") return facts.quizMode === "off" ? why("quizzes are off in Settings.") : null;
      return facts.quizMode === "gated" ? why("this project requires the quiz; quizzes are gated in Settings.") : null;
    case "manual-tests":
    case "skip-manual-tests":
      if (facts.manualTestMode === "off") return why("manual tests are off in Settings.");
      if (phase === "QUIZ") return why("manual tests come after the quiz: take or skip the quiz first.");
      if (phase !== "VERIFY") {
        return why(facts.isChunkOnShow ? "the chunk on show is past its manual tests." : noChunkOnShow(facts));
      }
      if (action === "skip-manual-tests" && facts.manualTestMode === "gated") {
        return why("this project requires every manual test to be checked off; they are gated in Settings.");
      }
      return null;
    case "fix-next":
    case "fix-last":
      if (!QUEUE_FIX_PHASES.includes(phase)) return why(noChunkYet(facts));
      return facts.waitingFixes.length > 0 ? null : why("no fix is waiting as a chunk of its own.");
    case "queue-fix":
      if (!QUEUE_FIX_PHASES.includes(phase)) {
        return why(phase === "DONE" ? "the task is finished, so this is new work." : noChunkYet(facts));
      }
      return facts.isJustInTime
        ? null
        : why("this plan's code was written ahead of time, so it can't take a new chunk.");
    case "queue-plan":
      if (!CHAT_IDLE.includes(phase)) return null;
      return why("no task is under way, so this is new work that can start now.");
    case "add-to-plan":
      if (facts.bigRequests.length === 0) return why(NO_BIG_REQUEST);
      return DELIVERY_PHASES.includes(phase) && facts.isJustInTime && !facts.isSmallChange
        ? null
        : why("there is no plan being delivered that it could join.");
    case "approve-addition":
    case "change-addition":
      return facts.bigRequests.some(({ state }) => state === "review")
        ? null
        : why("no change to the plan is waiting for your review.");
    case "plan-later":
    case "drop-request":
      return facts.bigRequests.length > 0 ? null : why(NO_BIG_REQUEST);
    case "start-next-plan":
      if (facts.bigRequests.length === 0) return why(NO_BIG_REQUEST);
      return CHAT_IDLE.includes(phase) && phase !== "INIT"
        ? null
        : why(`a task is under way: ${phaseSummary(phase)} Finish it or start over first.`);
    case "fix-chunk":
    case "reexplain":
      if (phase === "QUIZ" || phase === "VERIFY" || phase === "AWAIT_DECISION") return null;
      return why(noChunkOnShow(facts));
    case "update-lld":
      if (phase === "REPLAN") return null;
      return why(
        phase === "REPLAN_REVIEW" ? "the update is already written; take it or keep the old LLD." : "nothing needs it.",
      );
    default:
      return action satisfies never;
  }
}

/** What an action does to a small change, where that differs from `SESSION_ACTION_HELP`. */
const SMALL_CHANGE_ACTION_HELP: Partial<Readonly<Record<SessionAction, string>>> = {
  "restart-plan":
    "do the small change again from the start, still in one chunk; note is everything the user now wants different, " +
    "with what you found out about it. This is the move when the user says it came out wrong and fix-chunk isn't " +
    "possible",
  "restart-spec":
    "write a full HLD for the change after all; only when the user asks for a design. note is what they want in it",
};

/** Each action that can run now, and each that can't with why, for the planner's prompt. */
export function renderSessionActions(facts: SessionFacts): string {
  const allowed: string[] = [];
  const refused: string[] = [];
  for (const action of SessionActionSchema.options) {
    const reason = checkSessionAction(action, facts);
    const help = (facts.isSmallChange ? SMALL_CHANGE_ACTION_HELP[action] : undefined) ?? SESSION_ACTION_HELP[action];
    if (reason === null) allowed.push(`- ${action}: ${help}`);
    else refused.push(`- ${action}: ${reason.replace(/^I can't [^:]+ right now: /, "")}`);
  }
  return [
    "Session actions you can take right now (route session, with session.action):",
    ...(allowed.length > 0 ? allowed : ["- (none)"]),
    "Session actions that are NOT possible right now, and why (LarkCode refuses them):",
    ...refused,
  ].join("\n");
}

const NO_BIG_REQUEST = "no big request is waiting.";

function nothingOnShow(facts: SessionFacts): string {
  if (facts.phase === "DONE") return "every chunk is approved already.";
  if (facts.hld.status === "none") return "no HLD has been written yet, so there's nothing to approve.";
  if (facts.lld.status === "none") return "the HLD is approved and the LLD hasn't been written yet.";
  return "the next chunk isn't in your files yet.";
}

function noLldYet(facts: SessionFacts): string {
  if (facts.hld.status === "none") return "no HLD or LLD has been written yet.";
  return "the LLD hasn't been written yet.";
}

function noChunkYet(facts: SessionFacts): string {
  switch (facts.lld.status) {
    case "none":
      return facts.hld.status === "none"
        ? "no HLD or LLD has been written yet, so there are no chunks."
        : "the LLD hasn't been written yet, so there are no chunks.";
    case "review":
      return "the LLD isn't approved yet, so no chunk has been delivered.";
    case "approved":
      return phaseSummary(facts.phase);
  }
}

function noChunkOnShow(facts: SessionFacts): string {
  if (facts.lld.status !== "approved") return noChunkYet(facts);
  return facts.phase === "DONE" ? "every chunk is approved; none is on show." : "no chunk is on show yet.";
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
