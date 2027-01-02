import { copyFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type TextTag, t, translator } from "@larkcode/i18n";
import type { MessageImage, ModelProvider } from "@larkcode/providers";
import {
  BigRequestPlaceSchema,
  type Budget,
  type ChatAttachment,
  type ChatMode,
  type ChatOffer,
  type ChatRoute,
  type ChatStep,
  type ChatTrigger,
  type ChatTurn,
  type ChunkId,
  type Cursor,
  emptyPlan,
  justInTimeAnswerKey,
  MAX_BIG_REQUEST_TITLE,
  MAX_CHAT_REASONING,
  MAX_CHAT_STEPS,
  MAX_CHAT_TURNS,
  type OfferChoice,
  type Phase,
  type PlanChunk,
  ProjectPathSchema,
  type Role,
  type SmallChange,
  SmallChangeSchema,
} from "@larkcode/schema";
import { z } from "zod";
import { type LoadedAttachments, NO_ATTACHMENTS, removeUnusedAttachments, withAttachments } from "./attachments.js";
import { keepForNextPlan } from "./big-requests.js";
import { FIND_CAUSE_GUIDE } from "./bug-hunt.js";
import { describeChatContext, withChatContext } from "./chat-context.js";
import {
  type Conversation,
  currentTaskTurns,
  latestMessages,
  loadConversation,
  renderConversation,
  turnNumber,
} from "./chat-history.js";
import {
  checkSessionAction,
  readSessionFacts,
  renderSessionActions,
  renderSessionFacts,
  SessionActionSchema,
  type SessionFacts,
} from "./chat-state.js";
import {
  answerWithTools,
  CHAT_TOOLS_GUIDE,
  ChatToolCallsSchema,
  type ChatToolResult,
  type ChatToolsOptions,
  renderToolResults,
  ToolNarrationSchema,
  toolImages,
} from "./chat-tools.js";
import { SMALL_CHANGE_MAX_LINES } from "./chunk-plan.js";
import { promptAllowance } from "./context-window.js";
import { conversationLanguage } from "./document-language.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import type { PageRenderer } from "./page-audit.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
import { type PlanningEvent, planSession } from "./planning.js";
import { ensureGitignore } from "./project-git.js";
import { assertNotReadOnly } from "./read-only.js";
import { type RolePrompt, runRole } from "./roles.js";
import { approve } from "./session.js";
import { isPrivatePath, readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore, PAST_TASKS_DIR } from "./store.js";
import { SPEC_TEMPLATE } from "./templates.js";
import { fitToolResults } from "./tool-results.js";
import { writingGuide } from "./writing-guide.js";

/** Phases where a chat message can start new work; elsewhere a task is under way and the chat only answers. */
export const CHAT_IDLE_PHASES: readonly Phase[] = ["SPEC", "DONE"];

/** The label of the checkpoint `startNewTask` takes, i.e. `refs/larkcode/checkpoints/new-task`. */
export const NEW_TASK_CHECKPOINT_LABEL = "new-task";

/** Phases where a spec, a plan or a re-plan waits for review, so a change request is feedback on it. */
export const CHAT_REVIEW_PHASES: readonly Phase[] = ["SPEC_REVIEW", "PLAN_REVIEW", "REPLAN_REVIEW"];

/** A session move the user asked for in the chat (route `session`). */
export const SessionMoveSchema = z.strictObject({
  action: SessionActionSchema,
  /**
   * For `go-to-chunk`: the chunk's id, such as "007". For `fix-chunk`: the id of the waiting fix it takes over, if the
   * user wants that one done in the chunk on show. For `fix-next` and `fix-last`: the id of the fix to move. For
   * `queue-fix`: "next" or "last" when the user said which. For a move of a big request that waits: its id. Otherwise
   * null.
   */
  chunkId: z.string().nullable(),
  /**
   * What else the user said that the move needs, or null: the reason for `reject`, what to change in the new plan for
   * `restart-plan`, what to change in the spec for `restart-spec`, the new request for `start-fresh`, the problem for
   * `fix-chunk` and `queue-fix`, the request for `queue-plan` when the message alone doesn't say it, what to change for
   * `change-addition`, anything added
   * for `draft-hld`, `one-chunk` or `split-chunks`, the focus for `reexplain`.
   */
  note: z.string().nullable(),
});
export type SessionMove = z.infer<typeof SessionMoveSchema>;

/** The planner's read of a chat message: how big it is and what to say back. */
export const TriageSchema = z.strictObject({
  /** A few sentences of reasoning the user sees, collapsed: what is being asked and how big it is. */
  assessment: z.string().min(1).max(2000),
  route: z.enum(["answer", "quick", "unsure", "plan", "feedback", "session"]),
  /** Set with route `session`: the move to make. Null otherwise. */
  session: SessionMoveSchema.nullable().default(null),
  /** About how many lines (added plus removed, tests left out) everything asked for would change; 0 for a question. */
  estimatedLines: z.int().min(0).max(1_000_000),
  /** With route `quick` or `unsure`: the change, sized up well enough to write it in one chunk. Null otherwise. */
  change: SmallChangeSchema.nullable().default(null),
  /** With session action `queue-plan`: what is saved about the big request. Null otherwise. */
  bigRequest: z
    .strictObject({
      /** A short name for it, such as "Public profile pages". */
      title: z.string().min(1).max(MAX_BIG_REQUEST_TITLE),
      suggested: BigRequestPlaceSchema,
      place: BigRequestPlaceSchema.nullable(),
    })
    .nullable()
    .default(null),
  /** Shown to the user: the answer, what the quick change will do, or why it needs a full plan. Light Markdown. */
  reply: z.string().min(1).max(8000),
  /** Files, folders or commands to look at before answering; LarkCode asks again with the results. See `CHAT_TOOLS_GUIDE`. */
  tools: ChatToolCallsSchema,
  /** With `tools`: what the planner is checking and why, shown in the chat as it works. See `SAY_GUIDE`. */
  say: ToolNarrationSchema,
});
export type Triage = z.infer<typeof TriageSchema>;

/** Input to the triage prompt. */
export interface TriagePromptInput {
  message: string;
  mode: ChatMode;
  /** The project's working tree as prompt text (see `renderSnapshot`). */
  project: string;
  /** The earlier conversation (see `loadConversation`). */
  conversation: Conversation;
  /** The session's task, when there is one (even a finished one): its phase, the request and the plan. */
  task: string | undefined;
  /** True when no task is under way (none yet, or the last one is DONE), so a message may start new work. */
  isIdle: boolean;
  budget: Budget;
  /** The session's facts and the session actions possible now, as prompt text (see `renderSessionFacts`). */
  state: string;
  /** What the tools the model asked for returned, newest last. */
  toolResults?: readonly ChatToolResult[];
  /** How many more rounds of tools the model may ask for after this one. */
  toolRoundsLeft?: number;
}

/** Asks the planner to answer a chat message or judge how big a change it is. */
export const triagePrompt: RolePrompt<TriagePromptInput, Triage> = {
  role: "planner",
  name: "chat_triage",
  system:
    "You are LarkCode's chat, in a coding harness that does the opposite of vibe coding: changes are designed " +
    "first, then delivered to a human in small reviewed chunks of up to about 200 lines, with explanations. A task goes: " +
    "High Level Design (HLD), reviewed and approved; Low Level Design (LLD, the chunk plan), reviewed and approved; " +
    "then each chunk, with its quiz and manual tests where they are on.\n\n" +
    "Read the user's message and choose a route:\n" +
    "- answer: a question, an explanation, or anything that needs no code change. Put the full answer in reply, " +
    "grounded in the project's files. Name files and functions in `backticks`. Also answer, with tools that do it " +
    "and estimatedLines 0, when the user asks you to do something on their machine rather than write code: " +
    "delete files, wipe the project to start over, install a package, run a command or a git operation. Moving, " +
    "copying or renaming files (an image, a font, a document), from another repository or folder too, is this when no " +
    "code has to change with it.\n" +
    "Size a code change by the lines somebody has to write, and by nothing else. Files that are only moved, copied or " +
    "renamed count 0 lines, images and other binary files too; only the references to them that change count. Touching " +
    "several files, another folder or another repository doesn't make a change bigger, and neither does having to look " +
    "something up first: look it up with the tools.\n" +
    `- quick: a small, clear code change: about ${SMALL_CHANGE_MAX_LINES} changed lines or fewer in all, not counting ` +
    "tests (a bug fix, spacing or styling, broken images, a moved file and the lines that point to it, a flag, a small " +
    "function). Add up everything the message asks for: several small fixes are still quick when together they stay under that, however many files they " +
    "touch. reply says in one or two sentences what you will change; LarkCode then writes all of it at once, in one " +
    "chunk, with no design or plan first. The chunker sees only the project and the files the user sent, " +
    "and writes only text. So when a change, a fix or a second try needs a file from another folder or repository (a " +
    "logo, a font), find the right one with the tools, look at it when it is an image, and cp it into the folder with " +
    "the files the user sent, named below (mkdir -p it first when it holds none yet), under a clear name nothing there " +
    "has. Then name its stand-in, `larkcode-file:` and that name, in brief (or in the session move's note), with what " +
    "it is for.\n" +
    "- unsure: a clear code change that you can't tell is under or over that size, even after a look at the files. " +
    "reply says briefly what makes the size hard to tell; LarkCode then asks the user whether they want it in one " +
    "chunk or split into chunks by feature, so don't ask that yourself.\n" +
    "- plan: anything clearly bigger, or with real design decisions for the user to review (a feature with several new " +
    "parts, a data model, an architecture), or any code change the user asks to have designed or planned first. A " +
    "design costs the user minutes of waiting and reading, so never choose it for a small change to be safe. reply " +
    "says briefly why it deserves a full plan with a reviewed HLD, and what the plan would cover. Requests already waiting for a " +
    "plan are folded in with this one by LarkCode, so the plan covers all of them; never say one was dropped.\n" +
    "- feedback: only while an HLD, LLD or LLD update is under review: the user wants something in it changed. reply " +
    "says in a sentence what will change; LarkCode then revises it.\n" +
    "- session: the user wants to move the session itself, which you do with a session action (a tool): set " +
    "session.action to one of the actions the prompt lists as possible right now. Pick only from that list; LarkCode " +
    "refuses anything else. When the user asks for a move that isn't possible, choose answer and explain why, using " +
    'the reason given, and say what is possible instead. "Go back to the HLD" (to revise or fix it) is ' +
    'restart-spec; "yes, write the plan" while requests wait to be started is draft-hld, "just do it in one chunk" is ' +
    'one-chunk and "split it up" is split-chunks; "write the LLD" is ' +
    "write-lld. Restarts take the delivered chunks out of the user's files and save everything in a checkpoint " +
    "first. Choose session only when the user clearly asks for the move; when unsure, answer and offer it. reply " +
    "says in a sentence what you will do.\n\n" +
    "The session's facts in the prompt (whether an HLD or LLD exists, the phase, the chunk on show, the requests " +
    "waiting) come from LarkCode's files and are always right. Never contradict them, whatever the conversation " +
    "says; if an earlier reply of yours got them wrong, say so plainly.\n\n" +
    "The user is in the LarkCode desktop app. Guide them only with what the app offers: the chat (they can ask you " +
    "to do any session action), the HLD, LLD, Changes, Quiz, Manual tests, Review and Code panels, the decision " +
    "card's buttons (Approve, Reject, Back, and its Start fresh… menu) and the Settings… dialog. Never tell them to " +
    "run a larkcode command, open a terminal or pass a flag: everything in the session can be done from the app.\n\n" +
    "assessment is your reasoning in two to four sentences: what is asked, which files it touches and roughly how " +
    "many lines. estimatedLines is your estimate of the lines it changes in all (0 for a question or a session " +
    "move, except start-fresh with a new request in note: size that request, and fill in change when it is small, so " +
    "that a small one is done in one chunk instead of getting an HLD). With quick and unsure, also fill in change; " +
    "leave it null otherwise. change is all the chunker is told, so it must stand on its own: title names the change; brief says everything the user asked for, one item for each, " +
    "with what is wrong now, what it should be and where in the code, and what matters in any image attached to the " +
    "message, which the chunker can't see; files lists the project files to change; verify says how the user can check it; checks " +
    'gives the project\'s install, build and test commands as lists of words, such as ["npm", "install"], leaving ' +
    "out any it doesn't have. Look at the files you need to be specific, then answer: a small change should start " +
    "quickly. " +
    "While a task is under way, a new code change never starts at once, and the user must never be told to ask for it " +
    "again later. A change of more than about " +
    `${SMALL_CHANGE_MAX_LINES} lines, or one with real design decisions, is a big request: choose session queue-plan, ` +
    "which saves it, and fill in bigRequest. title names it in a few words. suggested is this-plan when it belongs to " +
    "what the plan builds (it extends it, or the chunks still to come should know of it), and next-plan when it is a " +
    "separate feature. place is what the user said about that, if they did, otherwise null. reply says in one or two sentences " +
    "what you understood and why you suggest that place; the app then asks the user which they want, so don't ask it, and " +
    "don't say that it can't be done now. Only when the user wants the change instead of what is planned, start over with it " +
    "(restart-plan, restart-spec or start-fresh). While a design is under review, this is only for a request that has nothing to do with " +
    "that design; otherwise it is feedback. " +
    "A problem the user reports or a small fix they ask for while the task's chunks are being " +
    "delivered is different. Never choose quick then. When the code isn't at fault (see below), choose answer. Otherwise first decide whether it belongs to the chunk on show, from what the facts say " +
    "that chunk does and which files it changes:\n" +
    "- It belongs when it is about what the chunk adds or changes, or when the chunk caused it: choose session " +
    "fix-chunk, with the problem and your fix in note, even when the fix belongs in an earlier chunk's file.\n" +
    "- Otherwise choose session queue-fix: the fix becomes a chunk of its own, planned in the background, and the chunk " +
    "on show isn't touched. That the user came across it while trying the chunk, or can't test the chunk because of it, " +
    "doesn't make it part of it. Be quick: look at the running app and its output once, put any error you find in note, " +
    "and leave finding the exact cause to the chunk. " +
    "reply says that it isn't part of the chunk on show, in one sentence; the app then asks whether it comes next or " +
    "last, so don't ask that or say when it comes.\n" +
    "When you can't tell, choose queue-fix. When the user says where they want the fix, do as they say. With several " +
    "unrelated fixes in one message, put them all in one queue-fix: each gets its own chunk when it is planned. " +
    "When no task is under way, a message that describes code to build or change is quick or plan, never " +
    "answer, whatever the conversation says was approved before. " +
    "Never say you did something you didn't: answer moves nothing in the session, so don't claim you approved, " +
    "wrote, reset or started anything, except what the tools you ran did, as their results show. Be direct and concise; write like a senior engineer pairing with the user.\n\n" +
    `${FIND_CAUSE_GUIDE}\n\n${CHAT_TOOLS_GUIDE}\n\n` +
    writingGuide("chat"),
  schema: TriageSchema,
  render: ({
    message,
    mode,
    project,
    conversation,
    task,
    isIdle,
    budget,
    state,
    toolResults = [],
    toolRoundsLeft = 0,
  }) => {
    const parts = [
      project,
      `Line budget per chunk: about ${budget.targetMin} to ${budget.targetMax} lines (added plus removed).`,
      task === undefined
        ? "No task is under way: there is no HLD, no LLD and nothing approved in this session right now. Anything " +
          "the conversation says about an earlier HLD, LLD or approval is obsolete; ignore it."
        : `${isIdle ? "The last task is finished, so new work can start" : "A task is under way"}:\n${task}`,
      state,
    ];
    if (mode === "plan") parts.push("The user is in plan mode: any code change will get a full plan.");
    const earlier = renderConversation(conversation);
    if (earlier) parts.push(earlier);
    parts.push(`The user's message:\n${message}`);
    const tools = renderToolResults(toolResults, toolRoundsLeft);
    if (tools) parts.push(tools);
    return [{ role: "user", content: parts.join("\n\n") }];
  },
};

/** How the chat will handle a message: the planner's triage, with LarkCode's rules applied. */
export interface TriageResult {
  triage: Triage;
  /**
   * `answer`, `quick`, `unsure` (ask the user how to split it) or `plan` when idle; `feedback` only while something is
   * under review; `session` (with the triage's `session` move) once a task exists. Never a new change while a task is under way.
   */
  route: Extract<ChatRoute, "answer" | "quick" | "plan" | "feedback" | "session"> | "unsure";
  /** True when the session is idle (SPEC or DONE), so the message may start new work. */
  canStartWork: boolean;
  /**
   * With route `session`: the move to make, checked by code against the session's facts (`checkSessionAction`), and
   * made concrete (a `back` from an approved HLD is `restart-spec`).
   */
  move?: SessionMove;
  /**
   * Set when the planner picked a session action that isn't possible now: why, in words for the chat. The route is
   * then `answer`, and this replaces the planner's reply (which may claim the move was made).
   */
  refusal?: string;
  /**
   * Set when LarkCode turned a change the planner meant to start mid-task into fixing the chunk on show: what to say
   * instead of the planner's reply, which promises work as a new change.
   */
  reply?: string;
  /** Requests waiting for a plan (see `pendingRequests`), which new work started from this message folds in. */
  pending: readonly string[];
  /** The offers those requests are in, oldest first. */
  offers: readonly ChatOffer[];
  /** The session's facts the planner was given. */
  facts: SessionFacts;
}

/** Options for `triageMessage`. */
export interface TriageOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The files attached to the message: text files are quoted in the prompt and images sent with it. */
  attachments?: LoadedAttachments;
  /** Lets the planner read files and run commands, within the user's permissions. Unset: it is refused any. */
  tools?: ChatToolsOptions;
}

/**
 * Has the planner read a chat message against the project, the conversation and the task under way. A change is
 * only routed `quick` when it is at most `SMALL_CHANGE_MAX_LINES` lines, and only `answer` while a task is under way.
 * With `options.tools`, the planner may first read files and run commands, within the user's permissions.
 * @throws LarkCodeError when the planner model fails.
 */
export async function triageMessage(
  projectRoot: string,
  message: string,
  mode: ChatMode,
  options: TriageOptions,
): Promise<TriageResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const git = new GitHelper(root, { signal: options.signal });
  const [cursor, config, chat, snapshot] = await Promise.all([
    store.readCursor(),
    store.readConfig(),
    store.readChat(),
    git.listFiles().then((paths) => readProjectSnapshot(paths, workingTreeReader(root))),
  ]);
  const canStartWork = CHAT_IDLE_PHASES.includes(cursor.phase);
  const hasTask = cursor.phase !== "INIT" && cursor.phase !== "SPEC";
  const task = hasTask ? await describeTask(store, cursor) : undefined;
  const pending = pendingRequests(chat.turns);
  const facts = await readSessionFacts(store, pending);
  const attachments = options.attachments ?? NO_ATTACHMENTS;
  const context = options.tools ? await describeChatContext(root, options.tools) : undefined;
  const planner = options.providerFor("planner");
  const allowance = await promptAllowance(planner);
  const conversation = await loadConversation({
    store,
    chat,
    provider: planner,
    role: "planner",
    signal: options.signal,
  });
  const input = {
    message: withChatContext(withAttachments(message, attachments), context),
    mode,
    project: renderSnapshot(
      await snapshotFor(snapshot, [planner], { text: message, background: latestMessages(conversation) }),
    ),
    conversation,
    task,
    isIdle: canStartWork,
    budget: config.budget,
    state: `${renderSessionFacts(facts)}\n\n${renderSessionActions(facts)}`,
  };
  const triage = await answerWithTools(root, options.tools, async (toolResults, toolRoundsLeft) => {
    const { value } = await runRole(
      planner,
      triagePrompt,
      { ...input, toolResults: fitToolResults(toolResults, allowance.lookups), toolRoundsLeft },
      { signal: options.signal, images: [...attachments.images, ...toolImages(toolResults)] },
    );
    return value;
  });
  const route = routeFor(triage, cursor.phase);
  const base = { triage, canStartWork, pending, offers: openOffers(chat.turns), facts };
  if (route === "answer" && isChangeMidTask(triage, cursor.phase)) return changeMidTask(base, message);
  if (triage.route !== "session" || triage.session === null || route !== "session") {
    return { ...base, route };
  }
  const resolved = resolveSessionMove(triage.session, facts);
  if ("refusal" in resolved) return { ...base, route: "answer", refusal: resolved.refusal };
  if ("feedback" in resolved) return { ...base, route: "feedback" };
  return { ...base, route: "session", move: resolved.move };
}

/**
 * Whether the planner meant to start a code change (of any size) while a task is under way and nothing is under
 * review, which LarkCode never does: its reply would then promise work that never starts.
 */
function isChangeMidTask(triage: Triage, phase: Phase): boolean {
  if (CHAT_IDLE_PHASES.includes(phase) || CHAT_REVIEW_PHASES.includes(phase)) return false;
  return triage.route === "quick" || triage.route === "unsure" || triage.route === "plan";
}

/**
 * What a change asked for mid-task becomes, when the planner didn't say whether it belongs to the chunk on show. A
 * small one that changes a file of that chunk does, so the chunk is sent back to be fixed; any other small one becomes
 * a chunk of its own. Anything else is a big request, saved for the user to say where it goes, so they never have to
 * send it again.
 */
function changeMidTask(base: Omit<TriageResult, "route">, message: string): TriageResult {
  const { triage, facts } = base;
  const isSmall = triage.route === "quick";
  const canQueue = checkSessionAction("queue-fix", facts) === null;
  const chunkFiles = facts.currentChunk?.files ?? [];
  const isAboutChunk = triage.change?.files.some((file) => chunkFiles.includes(file)) ?? false;
  const canFix = checkSessionAction("fix-chunk", facts) === null;
  if (isSmall && canQueue && !(canFix && isAboutChunk)) {
    return {
      ...base,
      route: "session",
      move: { action: "queue-fix", chunkId: null, note: triage.assessment.trim() },
      reply: triage.assessment.trim(),
    };
  }
  if (isSmall && canFix) {
    const note = `${message.trim()}\n\n${triage.assessment.trim()}`;
    return {
      ...base,
      route: "session",
      move: { action: "fix-chunk", chunkId: null, note },
      reply: t`${triage.assessment.trim()}\n\nI'm fixing it in the chunk on show: I'll write the chunk again with the fix and show it to you.`,
    };
  }
  const refusal = checkSessionAction("queue-plan", facts);
  if (refusal !== null) return { ...base, route: "answer", refusal };
  return {
    ...base,
    route: "session",
    move: { action: "queue-plan", chunkId: null, note: null },
    reply: triage.assessment.trim(),
  };
}

/**
 * Checks a session move the planner asked for against the session's facts: returns the move to make, why it can't be
 * made (`refusal`), or `feedback` when it is really a change to the HLD under review. A `back` or a "go back to the
 * HLD" before any chunk exists means the HLD's review; once the HLD is under review, a change to it is feedback.
 */
export function resolveSessionMove(
  move: SessionMove,
  facts: SessionFacts,
): { move: SessionMove } | { refusal: string } | { feedback: true } {
  let action = move.action;
  if (action === "back" && facts.hld.status === "approved" && facts.lld.status !== "approved") action = "restart-spec";
  if (action === "restart-spec" && facts.hld.status === "review" && move.note) return { feedback: true };
  const refusal = checkSessionAction(action, facts);
  if (refusal !== null) return { refusal };
  return { move: { ...move, action } };
}

/**
 * The route LarkCode takes for `triage` at `phase`. A session move needs a task to move (any phase but INIT and
 * SPEC). While something is under review, a change is feedback on it. Elsewhere mid-task only answers, and when idle
 * the change's size decides (see `sizedRoute`).
 */
export function routeFor(triage: Triage, phase: Phase): TriageResult["route"] {
  const isIdle = CHAT_IDLE_PHASES.includes(phase);
  if (triage.route === "session" && triage.session !== null) {
    // Starting the requests waiting is how new work starts, so it is a move made with no task yet.
    if (START_ACTIONS.includes(triage.session.action) || (phase !== "INIT" && phase !== "SPEC")) return "session";
    // With no task yet there is nothing to start over: "forget everything and build this" is simply new work.
    return triage.session.note ? sizedRoute(triage) : "answer";
  }
  if (CHAT_REVIEW_PHASES.includes(phase)) return triage.route === "answer" ? "answer" : "feedback";
  if (!isIdle) return "answer";
  // Idle, a message the planner sized as code to write is new work, however it chose to reply: models that remember an
  // earlier task like to "answer" a fresh request as if it were already under way.
  if (triage.route === "session" || (triage.route === "answer" && triage.estimatedLines === 0)) return "answer";
  return sizedRoute(triage);
}

/** The session actions on requests that wait for a task to be started, which need none under way. */
const START_ACTIONS: readonly SessionMove["action"][] = [
  "draft-hld",
  "one-chunk",
  "split-chunks",
  "start-next-plan",
  "drop-request",
];

/** Whether a change of `estimatedLines` is small enough for one chunk; 0 means nobody sized it, or it writes nothing. */
export function isSmallSize(estimatedLines: number): boolean {
  return estimatedLines > 0 && estimatedLines <= SMALL_CHANGE_MAX_LINES;
}

/**
 * How big a change is, from both things the planner said about it: its route and its line count. When they agree, the
 * change is `quick` (at most `SMALL_CHANGE_MAX_LINES`) or a `plan`; when they don't, nobody knows, so it is `unsure`
 * and the user is asked. A message the planner didn't mean as a change (an answer, a session move) goes by its lines.
 */
function sizedRoute(triage: Triage): "quick" | "unsure" | "plan" {
  const { route, estimatedLines: lines } = triage;
  const isSmall = isSmallSize(lines);
  // A quick change of no lines only moves files about.
  switch (route) {
    case "unsure":
      return "unsure";
    case "quick":
      return isSmall || lines === 0 ? "quick" : "unsure";
    case "plan":
      return isSmall ? "unsure" : "plan";
    default:
      return isSmall ? "quick" : "plan";
  }
}

/**
 * The requests the user made that no HLD covers yet, oldest first: the open plan offers of the current task. A new
 * offer folds in the ones before it (see `recordChatTurn`), so this is the request each piece of new work must cover
 * in full; nothing the user asked for is dropped because they asked for something else before the HLD was written.
 */
export function pendingRequests(turns: readonly ChatTurn[]): string[] {
  return splitRequests(openOffers(turns).map((offer) => offer.request));
}

/** The current task's offers that the user hasn't taken up yet, oldest first. */
export function openOffers(turns: readonly ChatTurn[]): ChatOffer[] {
  return currentTaskTurns(turns).flatMap((turn) => (turn.offer?.status === "open" ? [turn.offer] : []));
}

/** `pending` and `request` as one request for the planner, numbered when there is more than one. */
export function foldRequests(pending: readonly string[], request: string | undefined): string {
  const all = splitRequests([...pending, ...(request?.trim() ? [request] : [])]);
  if (all.length <= 1) return all[0] ?? "";
  return [
    "Several requests, all to be covered by one design:",
    ...all.map((r, i) => `${i + 1}. ${r.replace(/\n/g, "\n   ")}`),
  ].join("\n");
}

/** Each request once, in order: a folded request (from `foldRequests`) is split back into its parts. */
function splitRequests(requests: readonly string[]): string[] {
  const parts = requests.flatMap((request) => {
    const lines = request.trim().split("\n");
    if (lines[0] !== "Several requests, all to be covered by one design:") return [request.trim()];
    return request
      .trim()
      .split(/\n(?=\d+\. )/)
      .slice(1)
      .map((item) =>
        item
          .replace(/^\d+\. /, "")
          .replace(/\n {3}/g, "\n")
          .trim(),
      );
  });
  return [...new Set(parts.filter((part) => part !== ""))];
}

/** What the session is doing, as prompt text: the phase, the request and the plan with the current chunk marked. */
export async function describeTask(store: HarnessStore, cursor: Cursor): Promise<string> {
  const [request, plan] = await Promise.all([
    // A task without a request yet (an interrupted quick change) just leaves it out.
    store.readText(HARNESS_FILES.request).catch((err: unknown) => {
      if (hasErrorCode(err, "ENOENT")) return "";
      throw err;
    }),
    store.readPlan(),
  ]);
  const lines = [`Phase: ${cursor.phase}.`];
  if (request.trim()) lines.push(`Request: ${request.trim()}`);
  if (plan.chunks.length > 0) {
    lines.push(
      `Plan:\n${plan.chunks.map((c) => `- ${c.id} ${c.title} (${c.status})${c.id === cursor.chunkId ? " <- current" : ""}`).join("\n")}`,
    );
  }
  return lines.join("\n");
}

/** Options for `startNewTask`. */
export type StartNewTaskOptions = SessionOptions;

/**
 * Starts the next task in the same session once the last one is DONE: clears the finished task's request, spec,
 * plan, chunks and answer key from LarkCode's state (the config, conventions, log and chat stay, and a copy of the
 * request, designs and plan goes to `past-tasks/`), adds any missing LarkCode rules to `.gitignore` (see `ensureGitignore`), takes a `new-task`
 * checkpoint of the project as it is, and moves to SPEC. Does nothing at SPEC.
 * @throws LarkCodeError at any other phase.
 */
export async function startNewTask(projectRoot: string, options: StartNewTaskOptions = {}): Promise<boolean> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`start a new task`);
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  if (cursor.phase === "SPEC") return false;
  requirePhase(cursor, ["DONE"], t`start a new task`);
  await keepFinishedTask(store, now());
  await keepForNextPlan(store);
  await Promise.all([
    rm(store.path("chunks"), { recursive: true, force: true, maxRetries: 5 }),
    rm(store.path(HARNESS_FILES.request), { force: true }),
    rm(store.path(HARNESS_FILES.answerKey), { force: true }),
    rm(store.path(HARNESS_FILES.lld), { force: true }),
    rm(store.path(HARNESS_FILES.replan), { force: true }),
    store.writePlan(emptyPlan()),
    store.writeText(HARNESS_FILES.spec, SPEC_TEMPLATE),
  ]);
  // Between tasks no checkpoint is being compared with the working tree, so a project set up before LarkCode kept
  // its own files out of git catches up here without its ignore rules looking like the user's edits.
  await ensureGitignore(root);
  const git = new GitHelper(root, { signal: options.signal });
  const checkpoint = await git.checkpoint(NEW_TASK_CHECKPOINT_LABEL, "LarkCode: new task");
  await store.appendLog({ ts: now().toISOString(), type: "checkpoint", ...checkpoint, chunkId: null });
  await moveTo(store, cursor, "SPEC", { now, chunkId: null, approvedSha: checkpoint.sha });
  return true;
}

/** Copies what was asked for and how it was designed to `past-tasks/<when>/`, for the user to read later. */
async function keepFinishedTask(store: HarnessStore, finishedAt: Date): Promise<void> {
  const folder = join(store.path(PAST_TASKS_DIR), finishedAt.toISOString().slice(0, 19).replaceAll(":", "-"));
  await mkdir(folder, { recursive: true });
  for (const file of [HARNESS_FILES.request, HARNESS_FILES.spec, HARNESS_FILES.lld, HARNESS_FILES.plan]) {
    try {
      await copyFile(store.path(file), join(folder, file));
    } catch (error) {
      // A small change has no designs.
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
  }
}

/** Options for `startSplitChange`. */
export interface SplitChangeOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with (credentials are removed first). */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: PlanningEvent) => void;
  /** Images the user attached to the request, for the spec writer to see (see `WriteSpecOptions.images`). */
  images?: readonly MessageImage[];
  /** Screenshots pages the request links as design references (see `WriteSpecOptions.renderPage`). */
  renderPage?: PageRenderer;
}

/** What `startSplitChange` set up. */
export interface SplitChangeResult {
  title: string;
  chunkCount: number;
  firstChunk: PlanChunk;
}

/**
 * Does a request from the chat in chunks split by feature, through the usual machinery but without the review stops:
 * a short spec with no clarifying questions (approved at once), then a plan of one chunk for each feature (approved at
 * once). The session ends at GENERATE_CHUNK on the first chunk, which the user then reviews as any other. If a
 * step fails, the session stays where it got to and the usual actions carry on from there.
 * @throws LarkCodeError away from SPEC, or when a model or the checks fail.
 */
export async function startSplitChange(
  projectRoot: string,
  request: string,
  options: SplitChangeOptions,
): Promise<SplitChangeResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), t`split a request into chunks`);
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  requirePhase(await store.readCursor(), ["SPEC"], t`split a request into chunks`);
  const common = { now: options.now, signal: options.signal, checkCache: options.checkCache };
  const { draft } = await writeSpec(
    root,
    { kind: "request", request },
    {
      ...common,
      providerFor: options.providerFor,
      quick: true,
      images: options.images,
      renderPage: options.renderPage,
    },
  );
  await approve(root, common);
  const { plan } = await planSession(root, {
    ...common,
    providerFor: options.providerFor,
    env: options.env,
    onProgress: options.onProgress,
    quick: true,
  });
  const approved = await approve(root, common);
  if (approved.approved !== "plan")
    throw new Error(`startSplitChange: expected to approve the plan, got ${approved.approved}`);
  return { title: draft.title, chunkCount: plan.chunks.length, firstChunk: approved.firstChunk };
}

/** The id of the only chunk of a small change. */
const ONLY_CHUNK_ID: ChunkId = "001";

/** Most characters of a request used as a title, when the planner didn't give the change one. */
const MAX_REQUEST_TITLE = 80;

/** What `startSmallChange` does: the user's request, and the planner's read of it when there is one. */
export interface SmallChangeRequest {
  request: string;
  change: SmallChange | undefined;
  /** The planner's estimate of the lines it changes, shown until the chunk is written. */
  estimatedLines?: number;
}

/**
 * Sets a small request from the chat up to be written in one chunk, with no design, no plan and no model call: the
 * planner already sized it up when it read the message. The brief stands in for the HLD, the plan is one chunk that
 * may change any file, and the session ends at GENERATE_CHUNK on it, passing the design and plan phases on the way so
 * that going back, starting over and the checkpoints work as in any other task.
 * @throws LarkCodeError away from SPEC.
 */
export async function startSmallChange(
  projectRoot: string,
  { request, change, estimatedLines = 0 }: SmallChangeRequest,
  options: SessionOptions = {},
): Promise<PlanChunk> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  await assertNotReadOnly(store, t`start a small change`);
  const now = options.now ?? (() => new Date());
  const cursor = await store.readCursor();
  requirePhase(cursor, ["SPEC"], t`start a small change`);
  const config = await store.readConfig();
  const title = change?.title.trim() || requestTitle(request);
  const brief = change?.brief.trim() || request.trim();
  const chunk: PlanChunk = {
    id: ONLY_CHUNK_ID,
    title,
    intent: brief,
    files: usableFiles(change?.files ?? []),
    estLines: estimatedLines,
    dependsOn: [],
    verify: change?.verify.trim() || t`Try what you asked for and check that it works.`,
    status: "pending",
    attempts: [],
    boilerplate: false,
    wholeRequest: true,
  };
  await Promise.all([
    store.writeText(HARNESS_FILES.request, `${request.trim()}\n`),
    store.writeText(HARNESS_FILES.spec, renderBrief(title, request, brief, translator(conversationLanguage(config)))),
    // The skills chosen for an earlier task don't belong to this one.
    store.writeActiveSkills({ active: [] }),
    ...(config.checks === undefined && change?.checks ? [store.writeConfig({ ...config, checks: change.checks })] : []),
  ]);
  await moveTo(store, cursor, "SPEC_REVIEW", { now });
  const approved = await approve(root, options);
  if (approved.approved !== "spec") {
    throw new Error(`startSmallChange: expected to approve the brief, got ${approved.approved}`);
  }
  await Promise.all([
    store.writePlan({ chunks: [chunk] }),
    store.writeAnswerKey(justInTimeAnswerKey(approved.checkpoint.sha)),
  ]);
  const atPlan = await moveTo(store, await store.readCursor(), "PLAN", { now });
  await moveTo(store, atPlan, "PLAN_REVIEW", { now });
  await approve(root, options);
  return chunk;
}

/** The brief as `spec.md`: the user's own words, then what the planner made of them. */
function renderBrief(title: string, request: string, brief: string, say: TextTag): string {
  const asked = request.trim();
  return [
    `# ${title}`,
    `_${say`A small change, done in one chunk without a design or a plan.`}_`,
    `${say`## What you asked for`}\n\n${asked}`,
    ...(brief === asked ? [] : [`${say`## What it takes`}\n\n${brief}`]),
  ]
    .join("\n\n")
    .concat("\n");
}

/** A title from the request: its first sentence, cut between words when it is long. */
function requestTitle(request: string): string {
  const line = request.trim().split("\n")[0]?.trim() ?? "";
  // A stop ends a sentence only before a capital, so "e.g. this" and "main.rs" don't.
  const sentence = line.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0]?.replace(/(?<!\.)\.$/, "") ?? "";
  if (sentence.length <= MAX_REQUEST_TITLE) return sentence;
  const cut = sentence.slice(0, MAX_REQUEST_TITLE - 1);
  // Text with no spaces, such as Chinese or a long URL, is cut where the room ends.
  return `${(cut.includes(" ") ? cut.replace(/\s+\S*$/, "") : cut).trimEnd()}…`;
}

/** The paths a chunk may list, each once: the planner's guess may name something outside the project. */
export function usableFiles(files: readonly string[]): string[] {
  return [...new Set(files)].filter((path) => ProjectPathSchema.safeParse(path).success && !isPrivatePath(path));
}

/**
 * Builds one chat turn as an action runs: the steps it takes, the models' reasoning as it streams, and the reply.
 * Reasoning and steps are capped (oldest dropped) so a long run can't outgrow `chat.json`.
 */
export class ChatTurnBuilder {
  route: ChatRoute | undefined;
  offer: ChatOffer | undefined;
  /** Set when the turn starts the task over, so later prompts leave out the turns before it. */
  startsOver = false;
  private reasoning = "";
  private steps: ChatStep[] = [];
  /** The step each activity key last wrote, to rewrite it in place. */
  private readonly activitySteps = new Map<string, ChatStep>();
  private readonly reply: string[] = [];

  constructor(
    readonly trigger: ChatTrigger,
    private readonly startedAt: Date,
  ) {}

  /** Adds a step, unless it repeats the one before. */
  addStep(kind: ChatStep["kind"], text: string): void {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const last = this.steps.at(-1);
    if (last?.kind === kind && last.text === trimmed) return;
    this.steps.push({ kind, text: trimmed });
    this.keepLatestSteps();
  }

  /** Drops the oldest steps past `MAX_CHAT_STEPS`, keeping notes while there are other steps to drop. */
  private keepLatestSteps(): void {
    let excess = this.steps.length - MAX_CHAT_STEPS;
    if (excess <= 0) return;
    const others = this.steps.filter((step) => step.kind !== "note").length;
    const dropsNotes = others < excess;
    this.steps = this.steps.filter((step) => {
      if (excess <= 0 || (!dropsNotes && step.kind === "note")) return true;
      excess -= 1;
      return false;
    });
  }

  /**
   * Adds a step for activity `key` (see `Activity`), or rewrites that step when the key has reported before, so a
   * count or a finished command updates its own line instead of adding another.
   */
  addActivity(key: string, text: string, kind: "step" | "note" = "step"): void {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const earlier = this.activitySteps.get(key);
    const index = earlier === undefined ? -1 : this.steps.indexOf(earlier);
    const step: ChatStep = { kind, text: trimmed };
    this.activitySteps.set(key, step);
    if (index !== -1) {
      this.steps[index] = step;
      return;
    }
    this.steps.push(step);
    this.keepLatestSteps();
  }

  addReasoning(delta: string): void {
    this.reasoning = (this.reasoning + delta).slice(-MAX_CHAT_REASONING);
  }

  /** Starts a new block of reasoning (another model call), separated from the last by a blank line. */
  breakReasoning(): void {
    if (this.reasoning !== "" && !this.reasoning.endsWith("\n\n")) this.addReasoning("\n\n");
  }

  addReply(...paragraphs: string[]): void {
    for (const paragraph of paragraphs) if (paragraph.trim() !== "") this.reply.push(paragraph.trim());
  }

  /** The finished turn, without its id (`recordChatTurn` assigns one). */
  finish(outcome: ChatTurn["outcome"]): Omit<ChatTurn, "id"> {
    return {
      ts: this.startedAt.toISOString(),
      trigger: this.trigger,
      ...(this.route ? { route: this.route } : {}),
      reasoning: this.reasoning.trim(),
      steps: [...this.steps],
      reply: [...this.reply],
      outcome,
      ...(this.offer ? { offer: this.offer } : {}),
      ...(this.startsOver ? { startsOver: true as const } : {}),
    };
  }
}

/**
 * Appends a turn to `chat.json` with the next id, dropping the oldest turns past `MAX_CHAT_TURNS`. A turn with an offer
 * (new work, offered or started) folds in the requests of the offers still open, so those are marked `folded`; a turn
 * that starts the task over dismisses them. Anything else (a question answered, a button pressed) leaves them open:
 * the requests still wait for a plan.
 */
export async function recordChatTurn(projectRoot: string, turn: Omit<ChatTurn, "id">): Promise<ChatTurn> {
  const store = new HarnessStore(resolve(projectRoot));
  const chat = await store.readChat();
  const id = `t${nextTurnNumber(chat.turns)}`;
  const recorded: ChatTurn = { id, ...turn };
  const settled = turn.offer ? ("folded" as const) : turn.startsOver ? ("dismissed" as const) : undefined;
  const earlier = settled
    ? chat.turns.map((t) => (t.offer?.status === "open" ? { ...t, offer: { ...t.offer, status: settled } } : t))
    : chat.turns;
  const all = [...earlier, recorded];
  const kept = all.slice(-MAX_CHAT_TURNS);
  // A summary of the task that just ended would only mislead the next one's models.
  const { summary, ...rest } = chat;
  await store.writeChat({ ...rest, turns: kept, ...(summary && !turn.startsOver ? { summary } : {}) });
  await removeUnusedAttachments(projectRoot, kept, all.slice(0, all.length - kept.length));
  return recorded;
}

/** The open offers of the current task (see `openOffers`), each with the files sent with it. */
export async function openChatOffers(projectRoot: string): Promise<Pick<TakenOffer, "request" | "attachments">[]> {
  const { turns } = await new HarnessStore(resolve(projectRoot)).readChat();
  return currentTaskTurns(turns).flatMap(({ offer, trigger }) =>
    offer?.status === "open"
      ? [{ request: offer.request, attachments: trigger.type === "message" ? (trigger.attachments ?? []) : [] }]
      : [],
  );
}

/** The request a taken offer was for, with the files attached to the message that asked for it. */
export interface TakenOffer {
  request: string;
  /** The change as the planner sized it up, when it did. */
  change: SmallChange | undefined;
  attachments: readonly ChatAttachment[];
}

/**
 * Takes up the open offer in turn `turnId`: marks it with `choice` and returns the request it was for.
 * @throws LarkCodeError when there is no such turn or its offer isn't open any more.
 */
export async function takeChatOffer(projectRoot: string, turnId: string, choice: OfferChoice): Promise<TakenOffer> {
  const store = new HarnessStore(resolve(projectRoot));
  const chat = await store.readChat();
  const turn = chat.turns.find((t) => t.id === turnId);
  const offer = turn?.offer;
  if (offer?.status !== "open") {
    throw new LarkCodeError(t`That offer isn't open any more. Send the request again to start over.`);
  }
  const { request, change } = offer;
  await store.writeChat({
    ...chat,
    turns: chat.turns.map((t) => (t.id === turnId ? { ...t, offer: { ...offer, status: choice } } : t)),
  });
  return { request, change, attachments: turn?.trigger.type === "message" ? (turn.trigger.attachments ?? []) : [] };
}

/**
 * Opens the offer in turn `turnId` again, after the work started from it failed or was cancelled before anything was
 * written, so its requests still wait for a plan. Does nothing when there is no such offer.
 */
export async function reopenChatOffer(projectRoot: string, turnId: string): Promise<void> {
  const store = new HarnessStore(resolve(projectRoot));
  const chat = await store.readChat();
  if (!chat.turns.some((t) => t.id === turnId && t.offer)) return;
  await store.writeChat({
    ...chat,
    turns: chat.turns.map((t) => (t.id === turnId && t.offer ? { ...t, offer: { ...t.offer, status: "open" } } : t)),
  });
}

function nextTurnNumber(turns: readonly ChatTurn[]): number {
  let max = 0;
  for (const turn of turns) max = Math.max(max, turnNumber(turn.id));
  return max + 1;
}
