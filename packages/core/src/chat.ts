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
import { QUICK_CHANGE_MAX_CHUNKS } from "./chunk-plan.js";
import { hasErrorCode, LarkCodeError } from "./errors.js";
import { GitHelper } from "./git.js";
import { moveTo, requirePhase, type SessionOptions } from "./phases.js";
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
export const CHAT_HISTORY_TURNS = 8;

/** The label of the checkpoint `startNewTask` takes, i.e. `refs/larkcode/checkpoints/new-task`. */
export const NEW_TASK_CHECKPOINT_LABEL = "new-task";

/** Phases where a spec, a plan or a re-plan waits for review, so a change request is feedback on it. */
export const CHAT_REVIEW_PHASES: readonly Phase[] = ["SPEC_REVIEW", "PLAN_REVIEW", "REPLAN_REVIEW"];

/**
 * What the user can ask the chat to do to the session itself, from any phase of a task: approve or reject what is on
 * show, go back one step, go back to an earlier chunk and continue from there, or start over from the plan, the spec
 * or a new request.
 */
export const SessionActionSchema = z.enum([
  "approve",
  "reject",
  "back",
  "go-to-chunk",
  "restart-plan",
  "restart-spec",
  "start-fresh",
]);
export type SessionAction = z.infer<typeof SessionActionSchema>;

/** A session move the user asked for in the chat (route `session`). */
export const SessionMoveSchema = z.strictObject({
  action: SessionActionSchema,
  /** For `go-to-chunk`: the chunk's id, such as "007". Otherwise null. */
  chunkId: z.string().nullable(),
  /**
   * What else the user said that the move needs, or null: the reason for `reject`, what to change in the new plan for
   * `restart-plan`, what to change in the spec for `restart-spec`, the new request for `start-fresh`.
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
});
export type Triage = z.infer<typeof TriageSchema>;

/** An earlier exchange, for context. */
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
}

/** Asks the planner to answer a chat message or judge how big a change it is. */
export const triagePrompt: RolePrompt<TriagePromptInput, Triage> = {
  role: "planner",
  name: "chat_triage",
  system:
    "You are LarkCode's chat, in a coding harness that does the opposite of vibe coding: changes are designed " +
    "first, then delivered to a human in small reviewed chunks of about 50 lines, with explanations.\n\n" +
    "Read the user's message and choose a route:\n" +
    "- answer: a question, an explanation, or anything that needs no code change. Put the full answer in reply, " +
    "grounded in the project's files. Name files and functions in `backticks`.\n" +
    `- quick: a small, well-defined code change that fits in 1 to ${QUICK_CHANGE_MAX_CHUNKS} chunks of the line ` +
    "budget (a bug fix, a flag, a small function and its test). reply says in one or two sentences what you will " +
    "change; LarkCode then writes it and delivers it chunk by chunk for review.\n" +
    "- plan: anything bigger or open-ended (a new feature, several components, unclear scope). reply says briefly " +
    "why it deserves a full plan with a reviewed spec, and what the plan would cover.\n\n" +
    "- feedback: only while a spec, plan or re-plan is under review: the user wants something in it changed. reply " +
    "says in a sentence what will change; LarkCode then revises it.\n" +
    "- session: the user wants to move the session itself. Set session.action to one of: approve (approve what is " +
    "on show), reject (reject the chunk on show for a different approach, or keep the old plan at a re-plan; note is " +
    "the reason), back (undo the chunk on show and reopen the one before), go-to-chunk (go back to an earlier chunk " +
    "and continue from there; chunkId is its id from the plan), restart-plan (scrap the delivered chunks and the " +
    "plan's review starts again; if they want a new or different plan, note says what it should be, such as \"A " +
    'new plan from scratch, same scope", and LarkCode writes a new plan without looking at the old one; null only ' +
    "to review the same plan again), restart-spec (scrap the plan too and start again from the spec's review; note " +
    "is how to change the spec, if they said), start-fresh (scrap the whole task, spec included, and start from a " +
    "blank request; note is the new request in full, if they gave one). Restarts take the " +
    "delivered chunks out of the user's files and save everything in a checkpoint first. Only choose session when " +
    "the user clearly asks for the move; when unsure, answer and offer it. reply says in a sentence what you will do.\n\n" +
    "assessment is your reasoning in two to four sentences: what is asked, which files it touches and roughly how " +
    "many lines. estimatedChunks is your estimate of the chunks it takes (0 for a question or a session move). " +
    "While a task is under way, a new code change can't start until it is finished or scrapped: answer, and say " +
    "the user can finish the task, or start over with the change (restart-plan, restart-spec or start-fresh). " +
    "When no task is under way, a message that describes something to build or change is quick or plan, never " +
    "answer, whatever the conversation says was approved before. " +
    "Never say you did something the route doesn't do: answer changes nothing, so don't claim you approved, " +
    "wrote, reset or started anything. Be direct and concise; write like a senior engineer pairing with the user.\n\n" +
    writingGuide("chat"),
  schema: TriageSchema,
  render: ({ message, mode, project, history, task, isIdle, budget }) => {
    const parts = [
      project,
      `Line budget per chunk: about ${budget.targetMin} to ${budget.targetMax} lines (added plus removed).`,
      task === undefined
        ? "No task is under way: there is no spec, no plan and nothing approved in this session right now. Anything " +
          "the conversation says about an earlier spec, plan or approval is obsolete; ignore it."
        : `${isIdle ? "The last task is finished, so new work can start" : "A task is under way"}:\n${task}`,
    ];
    if (mode === "plan") parts.push("The user is in plan mode: any code change will get a full plan.");
    if (history.length > 0) {
      parts.push(
        `The conversation so far, oldest first:\n${history.map((h) => `User: ${h.user}\nLarkCode: ${h.reply}`).join("\n\n")}`,
      );
    }
    parts.push(`The user's message:\n${message}`);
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
}

/** Options for `triageMessage`. */
export interface TriageOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The files attached to the message: text files are quoted in the prompt and images sent with it. */
  attachments?: LoadedAttachments;
}

/**
 * Has the planner read a chat message against the project, the conversation and the task under way. A change is
 * only routed `quick` when it fits in `QUICK_CHANGE_MAX_CHUNKS` chunks, and only `answer` while a task is under way.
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
  const attachments = options.attachments ?? NO_ATTACHMENTS;
  const { value: triage } = await runRole(
    options.providerFor("planner"),
    triagePrompt,
    {
      message: withAttachments(message, attachments),
      mode,
      project: renderSnapshot(snapshot),
      history: chatHistory(chat.turns),
      task,
      isIdle: canStartWork,
      budget: config.budget,
    },
    { signal: options.signal, images: attachments.images },
  );
  return { triage, route: routeFor(triage, cursor.phase), canStartWork };
}

/**
 * The route LarkCode takes for `triage` at `phase`. A session move needs a task to move (any phase but INIT and
 * SPEC). While something is under review, a change is feedback on it. Elsewhere mid-task only answers, and when idle
 * anything over the quick limit gets a full plan.
 */
export function routeFor(triage: Triage, phase: Phase): TriageResult["route"] {
  const isIdle = CHAT_IDLE_PHASES.includes(phase);
  if (triage.route === "session" && triage.session !== null) {
    if (phase !== "INIT" && phase !== "SPEC") return "session";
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
 * The last few exchanges that started with a message, as prompt context. An earlier message's attachments are named
 * but not sent again.
 */
export function chatHistory(turns: readonly ChatTurn[]): ChatHistoryEntry[] {
  return currentTaskTurns(turns)
    .flatMap((turn) => (turn.trigger.type === "message" ? [{ trigger: turn.trigger, reply: turn.reply }] : []))
    .slice(-CHAT_HISTORY_TURNS)
    .map(({ trigger, reply }) => ({
      user: `${trigger.text}${attachmentNote(trigger.attachments)}`,
      reply: reply.join("\n") || "(no reply)",
    }));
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
    { ...common, providerFor: options.providerFor, quick: true, images: options.images },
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
  private readonly steps: ChatStep[] = [];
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
    if (this.steps.length > MAX_CHAT_STEPS) this.steps.splice(0, this.steps.length - MAX_CHAT_STEPS);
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
 * Appends a turn to `chat.json` with the next id, dropping the oldest turns past `MAX_CHAT_TURNS`. A new message
 * dismisses any plan offer still open: the user moved on.
 */
export async function recordChatTurn(projectRoot: string, turn: Omit<ChatTurn, "id">): Promise<ChatTurn> {
  const store = new HarnessStore(resolve(projectRoot));
  const chat = await store.readChat();
  const id = `t${nextTurnNumber(chat.turns)}`;
  const recorded: ChatTurn = { id, ...turn };
  const earlier =
    turn.trigger.type === "message"
      ? chat.turns.map((t) =>
          t.offer?.status === "open" ? { ...t, offer: { ...t.offer, status: "dismissed" as const } } : t,
        )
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

function nextTurnNumber(turns: readonly ChatTurn[]): number {
  let max = 0;
  for (const turn of turns) max = Math.max(max, Number(turn.id.slice(1)));
  return max + 1;
}
