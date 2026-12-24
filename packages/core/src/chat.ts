import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { MessageImage, ModelProvider } from "@larkcode/providers";
import {
  type Budget,
  type ChatAttachment,
  type ChatMode,
  type ChatOffer,
  type ChatRoute,
  type ChatStep,
  type ChatTrigger,
  type ChatTurn,
  type Cursor,
  emptyPlan,
  MAX_CHAT_REASONING,
  MAX_CHAT_STEPS,
  MAX_CHAT_TURNS,
  type Phase,
  type PlanChunk,
  type Role,
} from "@larkcode/schema";
import { z } from "zod";
import {
  attachmentNote,
  type LoadedAttachments,
  NO_ATTACHMENTS,
  removeUnusedAttachments,
  withAttachments,
} from "./attachments.js";
import { describeChatContext, withChatContext } from "./chat-context.js";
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
import { QUICK_CHANGE_MAX_CHUNKS } from "./chunk-plan.js";
import { codeSelectionNote } from "./code-selection.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import type { PageRenderer } from "./page-audit.js";
import { moveTo, phaseSummary, requirePhase, type SessionOptions } from "./phases.js";
import { type PlanningEvent, planSession } from "./planning.js";
import { ensureGitignore } from "./project-git.js";
import { assertNotReadOnly } from "./read-only.js";
import { type RolePrompt, runRole } from "./roles.js";
import { approve } from "./session.js";
import { readProjectSnapshot, renderSnapshot, workingTreeReader } from "./snapshot.js";
import { writeSpec } from "./spec.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { SPEC_TEMPLATE } from "./templates.js";
import { writingGuide } from "./writing-guide.js";

/** Phases where a chat message can start new work; elsewhere a task is under way and the chat only answers. */
export const CHAT_IDLE_PHASES: readonly Phase[] = ["SPEC", "DONE"];

/** How many earlier turns the triage prompt sees, newest last. */
export const CHAT_HISTORY_TURNS = 12;

/** The label of the checkpoint `startNewTask` takes, i.e. `refs/larkcode/checkpoints/new-task`. */
export const NEW_TASK_CHECKPOINT_LABEL = "new-task";

/** Phases where a spec, a plan or a re-plan waits for review, so a change request is feedback on it. */
export const CHAT_REVIEW_PHASES: readonly Phase[] = ["SPEC_REVIEW", "PLAN_REVIEW", "REPLAN_REVIEW"];

/** A session move the user asked for in the chat (route `session`). */
export const SessionMoveSchema = z.strictObject({
  action: SessionActionSchema,
  /** For `go-to-chunk`: the chunk's id, such as "007". Otherwise null. */
  chunkId: z.string().nullable(),
  /**
   * What else the user said that the move needs, or null: the reason for `reject`, what to change in the new plan for
   * `restart-plan`, what to change in the spec for `restart-spec`, the new request for `start-fresh`, anything added
   * for `draft-hld`, the focus for `reexplain`.
   */
  note: z.string().nullable(),
});
export type SessionMove = z.infer<typeof SessionMoveSchema>;

/** The planner's read of a chat message: how big it is and what to say back. */
export const TriageSchema = z.strictObject({
  /** A few sentences of reasoning the user sees, collapsed: what is being asked and how big it is. */
  assessment: z.string().min(1).max(2000),
  route: z.enum(["answer", "quick", "plan", "feedback", "session"]),
  /** Set with route `session`: the move to make. Null otherwise. */
  session: SessionMoveSchema.nullable().default(null),
  /** About how many chunks of the line budget the change would take; 0 for a question. */
  estimatedChunks: z.int().min(0).max(100),
  /** Shown to the user: the answer, what the quick change will do, or why it needs a full plan. Light Markdown. */
  reply: z.string().min(1).max(8000),
  /** Files, folders or commands to look at before answering; LarkCode asks again with the results. See `CHAT_TOOLS_GUIDE`. */
  tools: ChatToolCallsSchema,
  /** With `tools`: what the planner is checking and why, shown in the chat as it works. See `SAY_GUIDE`. */
  say: ToolNarrationSchema,
});
export type Triage = z.infer<typeof TriageSchema>;

/** An earlier exchange, for context: a message the user sent, or a button they pressed (`user` says which). */
export interface ChatHistoryEntry {
  user: string;
  reply: string;
}

/** Input to the triage prompt. */
export interface TriagePromptInput {
  message: string;
  mode: ChatMode;
  /** The project's working tree as prompt text (see `renderSnapshot`). */
  project: string;
  history: readonly ChatHistoryEntry[];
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
    "first, then delivered to a human in small reviewed chunks of about 50 lines, with explanations. A task goes: " +
    "High Level Design (HLD), reviewed and approved; Low Level Design (LLD, the chunk plan), reviewed and approved; " +
    "then each chunk, with its quiz and manual tests where they are on.\n\n" +
    "Read the user's message and choose a route:\n" +
    "- answer: a question, an explanation, or anything that needs no code change. Put the full answer in reply, " +
    "grounded in the project's files. Name files and functions in `backticks`. Also answer, with tools that do it " +
    "and estimatedChunks 0, when the user asks you to do something on their machine rather than write code: " +
    "delete files, wipe the project to start over, install a package, run a command or a git operation.\n" +
    `- quick: a small, well-defined code change that fits in 1 to ${QUICK_CHANGE_MAX_CHUNKS} chunks of the line ` +
    "budget (a bug fix, a flag, a small function and its test). reply says in one or two sentences what you will " +
    "change; LarkCode then writes it and delivers it chunk by chunk for review.\n" +
    "- plan: anything bigger or open-ended (a new feature, several components, unclear scope). reply says briefly " +
    "why it deserves a full plan with a reviewed HLD, and what the plan would cover. Requests already waiting for a " +
    "plan are folded in with this one by LarkCode, so the plan covers all of them; never say one was dropped.\n" +
    "- feedback: only while an HLD, LLD or LLD update is under review: the user wants something in it changed. reply " +
    "says in a sentence what will change; LarkCode then revises it.\n" +
    "- session: the user wants to move the session itself, which you do with a session action (a tool): set " +
    "session.action to one of the actions the prompt lists as possible right now. Pick only from that list; LarkCode " +
    "refuses anything else. When the user asks for a move that isn't possible, choose answer and explain why, using " +
    'the reason given, and say what is possible instead. "Go back to the HLD" (to revise or fix it) is ' +
    'restart-spec; "yes, write the plan" while requests wait for a plan is draft-hld; "write the LLD" is ' +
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
    "many lines. estimatedChunks is your estimate of the chunks it takes (0 for a question or a session move). " +
    "While a task is under way, a new code change can't start until it is finished or scrapped: answer, and say " +
    "the user can finish the task, or start over with the change (restart-plan, restart-spec or start-fresh). " +
    "The exception is the chunk on show: when the user reports a problem with it (an error, a screen that doesn't " +
    "work while they try it or its manual tests) or asks for a small fix to it, choose session fix-chunk, with the " +
    "problem and your fix in note, even when the fix belongs in an earlier chunk's file. Never choose quick then. " +
    "When no task is under way, a message that describes code to build or change is quick or plan, never " +
    "answer, whatever the conversation says was approved before. " +
    "Never say you did something you didn't: answer moves nothing in the session, so don't claim you approved, " +
    "wrote, reset or started anything, except what the tools you ran did, as their results show. Be direct and concise; write like a senior engineer pairing with the user.\n\n" +
    `${CHAT_TOOLS_GUIDE}\n\n` +
    writingGuide("chat"),
  schema: TriageSchema,
  render: ({ message, mode, project, history, task, isIdle, budget, state, toolResults = [], toolRoundsLeft = 0 }) => {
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
    if (history.length > 0) {
      parts.push(
        `The conversation so far, oldest first:\n${history.map((h) => `User: ${h.user}\nLarkCode: ${h.reply}`).join("\n\n")}`,
      );
    }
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
   * `answer`, `quick` or `plan` when idle; `feedback` only while something is under review; `session` (with the
   * triage's `session` move) once a task exists. Never a new change while a task is under way.
   */
  route: Extract<ChatRoute, "answer" | "quick" | "plan" | "feedback" | "session">;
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
 * only routed `quick` when it fits in `QUICK_CHANGE_MAX_CHUNKS` chunks, and only `answer` while a task is under way.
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
  const input = {
    message: withChatContext(withAttachments(message, attachments), context),
    mode,
    project: renderSnapshot(snapshot),
    history: chatHistory(chat.turns),
    task,
    isIdle: canStartWork,
    budget: config.budget,
    state: `${renderSessionFacts(facts)}\n\n${renderSessionActions(facts)}`,
  };
  const triage = await answerWithTools(root, options.tools, async (toolResults, toolRoundsLeft) => {
    const { value } = await runRole(
      options.providerFor("planner"),
      triagePrompt,
      { ...input, toolResults, toolRoundsLeft },
      { signal: options.signal, images: [...attachments.images, ...toolImages(toolResults)] },
    );
    return value;
  });
  const route = routeFor(triage, cursor.phase);
  const base = { triage, canStartWork, pending, facts };
  if (route === "answer" && isChangeMidTask(triage, cursor.phase)) return changeMidTask(base, message);
  if (triage.route !== "session" || triage.session === null || route === "quick" || route === "plan") {
    return { ...base, route };
  }
  const resolved = resolveSessionMove(triage.session, facts);
  if ("refusal" in resolved) return { ...base, route: "answer", refusal: resolved.refusal };
  if ("feedback" in resolved) return { ...base, route: "feedback" };
  return { ...base, route: "session", move: resolved.move };
}

/**
 * Whether the planner meant to start a code change (quick or plan) while a task is under way and nothing is under
 * review, which LarkCode never does: its reply would then promise work that never starts.
 */
function isChangeMidTask(triage: Triage, phase: Phase): boolean {
  if (CHAT_IDLE_PHASES.includes(phase) || CHAT_REVIEW_PHASES.includes(phase)) return false;
  return triage.route === "quick" || triage.route === "plan";
}

/**
 * What a change asked for mid-task becomes. A small one while a chunk is on show is a problem in that chunk (the
 * user is usually trying it), so the chunk is sent back to be fixed. Anything else can't start until the task is
 * finished or scrapped, which code says, since the planner's reply promises the change.
 */
function changeMidTask(base: Omit<TriageResult, "route">, message: string): TriageResult {
  const { triage, facts } = base;
  if (triage.route === "quick" && checkSessionAction("fix-chunk", facts) === null) {
    const note = `${message.trim()}\n\n${triage.assessment.trim()}`;
    return {
      ...base,
      route: "session",
      move: { action: "fix-chunk", chunkId: null, note },
      reply: `${triage.assessment.trim()}\n\nI'm fixing it in the chunk on show: I'll write the chunk again with the fix and show it to you.`,
    };
  }
  return {
    ...base,
    route: "answer",
    refusal:
      `I can't start a new change while a task is under way: ${phaseSummary(facts.phase)} Finish the task first, ` +
      "or ask me to start over with this change, from the LLD, from the HLD or from scratch.",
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
 * anything over the quick limit gets a full plan.
 */
export function routeFor(triage: Triage, phase: Phase): TriageResult["route"] {
  const isIdle = CHAT_IDLE_PHASES.includes(phase);
  if (triage.route === "session" && triage.session !== null) {
    // Drafting the HLD for the requests waiting is how new work starts, so it is a move made with no task yet.
    if (triage.session.action === "draft-hld" || (phase !== "INIT" && phase !== "SPEC")) return "session";
    // With no task yet there is nothing to start over: "forget everything and build this" is simply new work.
    return triage.session.note ? sizedRoute(triage) : "answer";
  }
  if (CHAT_REVIEW_PHASES.includes(phase)) return triage.route === "answer" ? "answer" : "feedback";
  if (!isIdle) return "answer";
  // Idle, a message the planner sized as code to write is new work, however it chose to reply: models that remember an
  // earlier task like to "answer" a fresh request as if it were already under way.
  if (triage.route === "session" || (triage.route === "answer" && triage.estimatedChunks === 0)) return "answer";
  return sizedRoute(triage);
}

/** `plan` for a planned or big change (or one of unknown size), `quick` for one within the quick limit. */
function sizedRoute(triage: Triage): "quick" | "plan" {
  if (triage.route === "plan" || triage.estimatedChunks === 0) return "plan";
  return triage.estimatedChunks > QUICK_CHANGE_MAX_CHUNKS ? "plan" : "quick";
}

/**
 * The last few exchanges, as prompt context: messages and button presses alike, since a press (Approve HLD, Draft a
 * full plan) moves the session as surely as a message, and a model shown only the messages thinks it never happened.
 * An earlier message's attachments are named but not sent again.
 */
export function chatHistory(turns: readonly ChatTurn[]): ChatHistoryEntry[] {
  return currentTaskTurns(turns)
    .slice(-CHAT_HISTORY_TURNS)
    .map((turn) => ({
      user:
        turn.trigger.type === "message"
          ? `${turn.trigger.text}${attachmentNote(turn.trigger.attachments)}${codeSelectionNote(turn.trigger.code)}`
          : `(pressed the "${turn.trigger.label}" button)`,
      reply:
        [
          ...turn.reply,
          ...(turn.outcome === "done" ? [] : [`(this ${turn.outcome === "failed" ? "failed" : "was cancelled"})`]),
        ].join("\n") || "(no reply)",
    }));
}

/**
 * The requests the user made that no HLD covers yet, oldest first: the open plan offers of the current task. A new
 * offer folds in the ones before it (see `recordChatTurn`), so this is the request each piece of new work must cover
 * in full; nothing the user asked for is dropped because they asked for something else before the HLD was written.
 */
export function pendingRequests(turns: readonly ChatTurn[]): string[] {
  const open = currentTaskTurns(turns).flatMap((turn) => (turn.offer?.status === "open" ? [turn.offer.request] : []));
  return splitRequests(open);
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

/**
 * The turns since the task last started over (from the turn that did it): what came before is about a task that no
 * longer exists, and models shown it latch on to its specs, plans and approvals.
 */
export function currentTaskTurns(turns: readonly ChatTurn[]): readonly ChatTurn[] {
  const start = turns.findLastIndex((turn) => turn.startsOver === true);
  return start === -1 ? turns : turns.slice(start);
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
 * plan, chunks and answer key from `.harness/` (the config, conventions, log and chat stay), adds any missing
 * LarkCode rules to `.gitignore` (see `ensureGitignore`), takes a `new-task`
 * checkpoint of the project as it is, and moves to SPEC. Does nothing at SPEC.
 * @throws LarkCodeError at any other phase.
 */
export async function startNewTask(projectRoot: string, options: StartNewTaskOptions = {}): Promise<boolean> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "start a new task");
  const root = resolve(projectRoot);
  const now = options.now ?? (() => new Date());
  const store = new HarnessStore(root);
  const cursor = await store.readCursor();
  if (cursor.phase === "SPEC") return false;
  requirePhase(cursor, ["DONE"], "start a new task");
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

/** Options for `startQuickChange`. */
export interface QuickChangeOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The environment check commands run with (credentials are removed first). */
  env: Readonly<Record<string, string | undefined>>;
  onProgress?: (event: PlanningEvent) => void;
  /** Images the user attached to the request, for the spec writer to see (see `WriteSpecOptions.images`). */
  images?: readonly MessageImage[];
  /** Screenshots pages the request links as design references (see `WriteSpecOptions.renderPage`). */
  renderPage?: PageRenderer;
}

/** What `startQuickChange` set up. */
export interface QuickChangeResult {
  title: string;
  chunkCount: number;
  firstChunk: PlanChunk;
}

/**
 * Does a small request from the chat through the usual machinery, without the review stops: a short spec with no
 * clarifying questions (approved at once), the hidden answer key, and a plan of as few chunks as possible (approved
 * at once). The session ends at GENERATE_CHUNK on the first chunk, which the user then reviews as any other. If a
 * step fails, the session stays where it got to and the usual actions carry on from there.
 * @throws LarkCodeError away from SPEC, or when a model or the checks fail.
 */
export async function startQuickChange(
  projectRoot: string,
  request: string,
  options: QuickChangeOptions,
): Promise<QuickChangeResult> {
  await assertNotReadOnly(new HarnessStore(resolve(projectRoot)), "start a quick change");
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  requirePhase(await store.readCursor(), ["SPEC"], "start a quick change");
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
    throw new Error(`startQuickChange: expected to approve the plan, got ${approved.approved}`);
  return { title: draft.title, chunkCount: plan.chunks.length, firstChunk: approved.firstChunk };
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
  await store.writeChat({ ...chat, turns: kept });
  await removeUnusedAttachments(projectRoot, kept, all.slice(0, all.length - kept.length));
  return recorded;
}

/** The request a taken offer was for, with the files attached to the message that asked for it. */
export interface TakenOffer {
  request: string;
  attachments: readonly ChatAttachment[];
}

/**
 * Takes up the open plan offer in turn `turnId`: marks it `plan` or `quick` and returns the request it was for.
 * @throws LarkCodeError when there is no such turn or its offer isn't open any more.
 */
export async function takeChatOffer(
  projectRoot: string,
  turnId: string,
  choice: "plan" | "quick",
): Promise<TakenOffer> {
  const store = new HarnessStore(resolve(projectRoot));
  const chat = await store.readChat();
  const turn = chat.turns.find((t) => t.id === turnId);
  const offer = turn?.offer;
  if (offer?.status !== "open") {
    throw new LarkCodeError("That offer isn't open any more. Send the request again to start over.");
  }
  const request = offer.request;
  await store.writeChat({
    ...chat,
    turns: chat.turns.map((t) => (t.id === turnId ? { ...t, offer: { request, status: choice } } : t)),
  });
  return { request, attachments: turn?.trigger.type === "message" ? (turn.trigger.attachments ?? []) : [] };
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
  for (const turn of turns) max = Math.max(max, Number(turn.id.slice(1)));
  return max + 1;
}
