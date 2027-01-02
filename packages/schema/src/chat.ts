import { type Message, msg } from "@larkcode/i18n";
import { z } from "zod";
import { ChatAttachmentSchema, MAX_CHAT_ATTACHMENTS } from "./attachment.js";
import { LineRangeSchema } from "./chunk.js";
import { ProjectPathSchema } from "./common.js";
import { CheckCommandsSchema } from "./config.js";

/** Most turns `chat.json` keeps; older ones are dropped first. */
export const MAX_CHAT_TURNS = 200;
/** Most characters of model reasoning a turn keeps; the start is dropped first. */
export const MAX_CHAT_REASONING = 20_000;
/** Most steps a turn keeps; the earliest are dropped first. */
export const MAX_CHAT_STEPS = 200;

/**
 * How the chat handles a request. `code`: LarkCode judges its size, does a small change in one chunk, asks how to
 * split one it can't size, and offers a full plan for anything bigger. `plan`: every request gets a reviewed spec and a full chunk plan.
 * `explain`: read-only; LarkCode only explains the spec, the plan and the code, and saves what it explains about the
 * code as margin notes. Nothing in the project or the session changes until the user leaves the mode.
 */
export const ChatModeSchema = z.enum(["code", "plan", "explain"]);
export type ChatMode = z.infer<typeof ChatModeSchema>;

/** Most characters of code one message can carry as its selection. */
export const MAX_CODE_SELECTION_CHARS = 20_000;

/**
 * Lines of code the user selected in the Changes or Code panel to ask about: the message is about them. `view` says
 * where they were chosen: `file` (lines of the file as it is), or `diff` (rows of a chunk's diff, each with its `+`,
 * `-` or space marker). `range` numbers the lines in the file as it is now, except for a selection of removed lines
 * only, which numbers them in the file as it was.
 */
export const FileSelectionSchema = z.strictObject({
  file: ProjectPathSchema,
  range: LineRangeSchema,
  view: z.enum(["file", "diff"]),
  text: z.string().min(1).max(MAX_CODE_SELECTION_CHARS),
});
export type FileSelection = z.infer<typeof FileSelectionSchema>;

/**
 * Output the user selected in a terminal tab to ask about: `terminal` is the tab's number as the panel shows it, and
 * `shell` the shell's program name (`zsh`) when it was running.
 */
export const TerminalSelectionSchema = z.strictObject({
  view: z.literal("terminal"),
  terminal: z.number().int().positive(),
  shell: z.string().min(1).max(200).optional(),
  text: z.string().min(1).max(MAX_CODE_SELECTION_CHARS),
});
export type TerminalSelection = z.infer<typeof TerminalSelectionSchema>;

/** What a message asks about: lines of code, or output from a terminal. */
export const CodeSelectionSchema = z.union([FileSelectionSchema, TerminalSelectionSchema]);
export type CodeSelection = z.infer<typeof CodeSelectionSchema>;

/**
 * "lines 12–18 of src/a.ts" (or "line 12 of …"), or "output from terminal 2", for the chat and the prompts.
 */
export function describeCodeSelection(selection: CodeSelection | Pick<FileSelection, "file" | "range">): string {
  if (isTerminalSelection(selection)) return `output from terminal ${selection.terminal}`;
  const { startLine, endLine } = selection.range;
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`;
  return `${lines} of ${selection.file}`;
}

/** True when the user selected terminal output rather than code. */
export function isTerminalSelection(selection: object): selection is TerminalSelection {
  return "view" in selection && selection.view === "terminal";
}

/** What started a turn: a message the user typed, or a button they pressed (Approve, Reject, ...). */
export const ChatTriggerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("message"),
    text: z.string().min(1),
    mode: ChatModeSchema,
    /** The files attached to the message, if any. */
    attachments: z.array(ChatAttachmentSchema).min(1).max(MAX_CHAT_ATTACHMENTS).optional(),
    /** The lines of code the message asks about, when the user selected some. */
    code: CodeSelectionSchema.optional(),
  }),
  z.strictObject({ type: z.literal("action"), label: z.string().min(1) }),
]);
export type ChatTrigger = z.infer<typeof ChatTriggerSchema>;

/**
 * One step LarkCode took during a turn, shown collapsed like a tool call: work it did (`step`), a clarifying
 * question the planner asked (`question`) and the user's answer to it (`answer`). A `note` is LarkCode saying what it
 * found or decided, in a sentence, shown as text in the conversation rather than collapsed.
 */
export const ChatStepSchema = z.strictObject({
  kind: z.enum(["step", "question", "answer", "note"]),
  text: z.string().min(1),
});
export type ChatStep = z.infer<typeof ChatStepSchema>;

/**
 * How the chat routed a message: answered it (`answer`), did it as a quick change (`quick`), wrote a full spec
 * (`plan`), offered a full plan or a choice of how to split the work (`offer`), took it as feedback on the spec or plan under review (`feedback`),
 * explained it in explain mode (`explain`), or moved the session as asked (`session`: approved, went back to a chunk,
 * started over from the plan or the spec, ...). `context` marks a turn that only changed what the models are told of the
 * conversation (compacted or cleared it), which is no part of the conversation itself.
 */
export const ChatRouteSchema = z.enum([
  "answer",
  "quick",
  "plan",
  "offer",
  "feedback",
  "explain",
  "session",
  "context",
]);
export type ChatRoute = z.infer<typeof ChatRouteSchema>;

/**
 * A small change as the planner sized it up: enough to write it in one chunk without a design or a plan. Every field
 * comes from the model as it answers, so `files` may hold paths that turn out not to be usable.
 */
export const SmallChangeSchema = z.strictObject({
  /** Names the change, such as "Fix the hero spacing and the logo images". */
  title: z.string().min(1).max(120),
  /** Everything asked for and how to do it, including what matters in any attached image: all the chunker is told. */
  brief: z.string().min(1).max(8000),
  /** The files it probably changes; a starting point, not a limit. */
  files: z.array(z.string()).max(50),
  /** How the user can check it: a command, or what to look at. */
  verify: z.string().min(1).max(1000),
  /** The project's install, build and test commands, used only when the project has none saved yet. */
  checks: CheckCommandsSchema.omit({ preview: true, pictures: true }).nullable().default(null),
});
export type SmallChange = z.infer<typeof SmallChangeSchema>;

/**
 * A choice the user has of how to do a request: open until they pick a full plan (`plan`), chunks split by feature
 * without a design to review (`split`) or everything in one chunk (`one-chunk`), a later request folds it in
 * (`folded`: that one's request covers this one too), or the task starts over (`dismissed`). An open offer is a
 * request waiting to be started. `quick` is what older versions saved for `split`.
 */
export const ChatOfferSchema = z.strictObject({
  request: z.string().min(1),
  status: z.enum(["open", "plan", "split", "one-chunk", "quick", "folded", "dismissed"]),
  /** Set when LarkCode couldn't tell whether the request is small, so one chunk is offered too. Absent: it is big. */
  size: z.literal("unsure").optional(),
  /** The change as the planner sized it up, for doing it in one chunk. */
  change: SmallChangeSchema.optional(),
});
export type ChatOffer = z.infer<typeof ChatOfferSchema>;

/** The ways to do an offered request. */
export const OfferChoiceSchema = z.enum(["plan", "split", "one-chunk"]);
export type OfferChoice = z.infer<typeof OfferChoiceSchema>;

/** What each choice is called on its button, and in the chat once it is pressed. */
export const OFFER_CHOICE_LABELS: Readonly<Record<OfferChoice, Message>> = {
  plan: msg("Draft a full plan"),
  split: msg("Split into chunks by feature"),
  "one-chunk": msg("Do it in one chunk"),
};

/** One exchange in the chat: what started it, what LarkCode thought and did, and its reply. */
export const ChatTurnSchema = z.strictObject({
  /** Unique within the chat, such as `t12`. */
  id: z.string().regex(/^t\d+$/),
  ts: z.iso.datetime(),
  trigger: ChatTriggerSchema,
  /** Set for messages, once LarkCode decided how to handle them. */
  route: ChatRouteSchema.optional(),
  /** The models' reasoning, where they show it, and the chat's own assessment of the request. */
  reasoning: z.string().max(MAX_CHAT_REASONING),
  steps: z.array(ChatStepSchema).max(MAX_CHAT_STEPS),
  /** LarkCode's reply, one paragraph per entry (light Markdown: `code`, **bold**, lists). */
  reply: z.array(z.string().min(1)),
  outcome: z.enum(["done", "failed", "cancelled"]),
  offer: ChatOfferSchema.optional(),
  /**
   * True when this turn started the task over (a restart, or a new task). The turns before it belong to an earlier
   * task, so the models are never shown them as context.
   */
  startsOver: z.literal(true).optional(),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

/** Most characters of the summary of a long conversation's older turns. */
export const MAX_CHAT_SUMMARY = 60_000;

/**
 * What the models are told of a long conversation's older turns in place of the turns themselves, which stay in
 * `turns` for the user to read. It covers the current task's turns up to and including `through`.
 */
export const ChatSummarySchema = z.strictObject({
  through: ChatTurnSchema.shape.id,
  text: z.string().min(1).max(MAX_CHAT_SUMMARY),
});
export type ChatSummary = z.infer<typeof ChatSummarySchema>;

/**
 * `chat.json`: the conversation in the desktop app's chat panel, oldest turn first, and the chat's mode.
 * The mode lives here, not in the window, because explain mode is enforced by core: while it is on, core refuses to
 * write project files or move the session (see `assertNotReadOnly` in core).
 */
export const ChatSchema = z.strictObject({
  /** Missing in chats saved before modes were saved: those are in code mode. */
  mode: ChatModeSchema.default("code"),
  turns: z.array(ChatTurnSchema).max(MAX_CHAT_TURNS),
  /** Set once the conversation outgrew what the models are sent in full. */
  summary: ChatSummarySchema.optional(),
});
export type Chat = z.infer<typeof ChatSchema>;

/** The chat before anything is said. */
export function emptyChat(): Chat {
  return { mode: "code", turns: [] };
}
