import { relative, resolve, sep } from "node:path";
import type { ModelProvider } from "@larkcode/providers";
import { AnnotationSchema, type Config, type Role } from "@larkcode/schema";
import { z } from "zod";
import { type LoadedAttachments, NO_ATTACHMENTS, withAttachments } from "./attachments.js";
import { describeTask, pendingRequests } from "./chat.js";
import { describeChatContext, withChatContext } from "./chat-context.js";
import { type Conversation, latestMessages, loadConversation, renderConversation } from "./chat-history.js";
import { readSessionFacts, renderSessionFacts } from "./chat-state.js";
import {
  answerWithTools,
  CHAT_LOOK_ONLY_TOOLS_GUIDE,
  ChatToolCallsSchema,
  type ChatToolResult,
  type ChatToolsOptions,
  renderToolResults,
  ToolNarrationSchema,
  toolImages,
} from "./chat-tools.js";
import { promptAllowance } from "./context-window.js";
import { hasErrorCode } from "./errors.js";
import { countLines, numberLines } from "./explain.js";
import { GitHelper } from "./git.js";
import { type SavedMarginNotes, saveMarginNotes } from "./margin-notes.js";
import type { SessionOptions } from "./phases.js";
import { type RolePrompt, runRole } from "./roles.js";
import {
  type ProjectSnapshot,
  readProjectSnapshot,
  renderFile,
  renderSnapshot,
  workingTreeReader,
} from "./snapshot.js";
import { snapshotFor } from "./snapshot-fit.js";
import { HARNESS_FILES, HarnessStore } from "./store.js";
import { SPEC_TEMPLATE } from "./templates.js";
import { fitToolResults } from "./tool-results.js";
import { writingGuide } from "./writing-guide.js";

/** Most notes one explain-mode answer may save. */
export const MAX_EXPLAIN_NOTES = 24;

const ExplainAnswerShapeSchema = z.strictObject({
  /** The answer shown in the chat. Light Markdown. */
  reply: z.string().min(1).max(12_000),
  /** Notes on the code the answer explains, saved as margin notes. */
  notes: z.array(AnnotationSchema).max(MAX_EXPLAIN_NOTES),
  /** Files, folders or commands to look at before answering; LarkCode asks again with the results. */
  tools: ChatToolCallsSchema,
  /** With `tools`: what the model is checking and why, shown in the chat as it works. */
  say: ToolNarrationSchema,
});
export type ExplainAnswer = z.infer<typeof ExplainAnswerShapeSchema>;

/** The answer's schema: notes must point at real lines of files whose text the model was shown. */
export function explainAnswerSchema(snapshot: ProjectSnapshot): z.ZodType<ExplainAnswer> {
  const lineCounts = new Map(snapshot.files.map((f) => [f.path, countLines(f.content)] as const));
  return ExplainAnswerShapeSchema.superRefine((value, ctx) => {
    value.notes.forEach((note, i) => {
      const lines = lineCounts.get(note.file);
      if (lines === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["notes", i, "file"],
          message: "notes can only point at files shown above or read with a tool",
        });
      } else if (note.range.endLine > lines) {
        ctx.addIssue({
          code: "custom",
          path: ["notes", i, "range"],
          message: `${note.file} has lines 1 to ${lines}; the range must be inside that`,
        });
      }
    });
  });
}

/** Input to the explain-mode prompt. */
export interface ExplainModePromptInput {
  message: string;
  snapshot: ProjectSnapshot;
  /** The spec, when one has been written. */
  spec: string | undefined;
  task: string;
  /** The earlier conversation (see `loadConversation`). */
  conversation: Conversation;
  depth: Config["depth"];
  /** What the tools the model asked for returned, newest last. */
  toolResults?: readonly ChatToolResult[];
  /** How many more rounds of tools the model may ask for after this one. */
  toolRoundsLeft?: number;
}

/** The explainer's prompt in explain mode: answer, and anchor notes to the code the answer covers. */
export function explainModePrompt(snapshot: ProjectSnapshot): RolePrompt<ExplainModePromptInput, ExplainAnswer> {
  return {
    role: "explainer",
    name: "explain_mode",
    system:
      "You are LarkCode's explain mode, in a coding harness that teaches people the code it writes. Explain mode is " +
      "strictly read-only: you explain the project's spec, plan, design and code, and nothing in the project " +
      "changes. Never offer to make a change yourself; if asked for one, say what it would involve and that the " +
      "user can switch to Code or Plan mode to make it. The user is in the LarkCode desktop app: point them to its " +
      "panels, buttons and chat, never to a larkcode command or a terminal. The session's facts in the prompt come " +
      "from LarkCode's files and are always right; never contradict them.\n\n" +
      "Answer the user's message:\n" +
      "- reply: the explanation, grounded in the project's files and the spec. Name files and functions in " +
      "`backticks`. Light Markdown (lists, `code`, **bold**).\n" +
      "- notes: for each piece of code your answer explains, a note on the exact lines (files are shown with line " +
      "numbers). Notes are saved and shown beside that code in the code browser for as long as it stays the same, " +
      "so each must make sense on its own, without the chat. kind is block (what a block does), line (one tricky " +
      "line), why (a design choice) or warning (a pitfall or limitation). Leave notes empty when the answer isn't " +
      "about specific code, such as a question about the spec or the plan. When the user selected lines to ask about, " +
      "answer about those lines and put at least one note on them. Output the user selected in a terminal isn't code: " +
      "explain it, and put notes only on code in the project that your answer explains (such as the line an error " +
      "points to).\n\n" +
      `${CHAT_LOOK_ONLY_TOOLS_GUIDE}\n\n` +
      writingGuide("explanation"),
    schema: explainAnswerSchema(snapshot),
    render: (input) => [{ role: "user", content: renderExplainModeInput(input) }],
  };
}

function renderExplainModeInput(input: ExplainModePromptInput): string {
  const { message, snapshot, spec, task, conversation, depth } = input;
  const parts = [renderSnapshot(snapshot, (path, content) => renderFile(path, numberLines(content)))];
  parts.push(spec ? `The spec:\n${spec}` : "No spec has been written yet.");
  parts.push(`The session:\n${task}`);
  parts.push(
    depth === "teach"
      ? "Depth: teach. The reader is learning: explain concepts and name the language features used."
      : "Depth: brief. The reader is experienced: focus on intent and non-obvious choices.",
  );
  const earlier = renderConversation(conversation);
  if (earlier) parts.push(earlier);
  parts.push(`The user's message:\n${message}`);
  const tools = renderToolResults(input.toolResults ?? [], input.toolRoundsLeft ?? 0);
  if (tools) parts.push(tools);
  return parts.join("\n\n");
}

/** Options for `explainMessage`. */
export interface ExplainMessageOptions extends SessionOptions {
  providerFor: (role: Role) => ModelProvider;
  /** The files attached to the message: text files are quoted in the prompt and images sent with it. */
  attachments?: LoadedAttachments;
  /** Lets the explainer read files and run commands, within the user's permissions. Unset: it is refused any. */
  tools?: ChatToolsOptions;
}

/**
 * The tool `results` with line numbers added to each project file the model read, so it can put notes on them as on
 * the files its prompt starts with, and the `paths` of those files.
 */
function numberFilesRead(
  root: string,
  results: readonly ChatToolResult[],
  whole: ProjectSnapshot,
): { results: ChatToolResult[]; paths: Set<string> } {
  const known = new Set(whole.files.map((file) => file.path));
  const paths = new Set<string>();
  const numbered = results.map((result) => {
    const path = relative(root, resolve(root, result.call.path)).split(sep).join("/");
    if (result.call.tool !== "read" || result.status !== "done" || !known.has(path)) return result;
    paths.add(path);
    return { ...result, output: numberLines(result.output) };
  });
  return { results: numbered, paths };
}

/** `shown` plus the files in `read`, from the `whole` project: all the files an answer may put notes on. */
function withFilesRead(shown: ProjectSnapshot, whole: ProjectSnapshot, read: ReadonlySet<string>): ProjectSnapshot {
  const isShown = new Set(shown.files.map((file) => file.path));
  return { ...shown, files: whole.files.filter((file) => isShown.has(file.path) || read.has(file.path)) };
}

/** What `explainMessage` answered and which notes it saved. */
export interface ExplainMessageResult {
  answer: ExplainAnswer;
  notes: SavedMarginNotes;
}

/**
 * Answers a chat message in explain mode. It reads the project, the spec and the session, and writes only LarkCode's
 * own `margin-notes.json` (the notes on the code it explained): never a project file, the cursor or the plan.
 * @throws LarkCodeError when the explainer model fails.
 */
export async function explainMessage(
  projectRoot: string,
  message: string,
  options: ExplainMessageOptions,
): Promise<ExplainMessageResult> {
  const root = resolve(projectRoot);
  const store = new HarnessStore(root);
  const git = new GitHelper(root, { signal: options.signal });
  const [cursor, config, chat, spec, wholeSnapshot] = await Promise.all([
    store.readCursor(),
    store.readConfig(),
    store.readChat(),
    store.readText(HARNESS_FILES.spec).catch((err: unknown) => {
      if (hasErrorCode(err, "ENOENT")) return "";
      throw err;
    }),
    git.listFiles().then((paths) => readProjectSnapshot(paths, workingTreeReader(root))),
  ]);
  const attachments = options.attachments ?? NO_ATTACHMENTS;
  const context = options.tools ? await describeChatContext(root, options.tools) : undefined;
  const explainer = options.providerFor("explainer");
  const allowance = await promptAllowance(explainer);
  const conversation = await loadConversation({
    store,
    chat,
    provider: explainer,
    role: "explainer",
    signal: options.signal,
  });
  const snapshot = await snapshotFor(wholeSnapshot, [explainer], {
    text: message,
    background: latestMessages(conversation),
  });
  let noted = snapshot;
  const input: ExplainModePromptInput = {
    message: withChatContext(withAttachments(message, attachments), context),
    snapshot,
    spec: spec.trim() === "" || spec === SPEC_TEMPLATE ? undefined : spec,
    task: `${await describeTask(store, cursor)}\n\n${renderSessionFacts(await readSessionFacts(store, pendingRequests(chat.turns)))}`,
    conversation,
    depth: config.depth,
  };
  const tools = options.tools && { ...options.tools, isLookOnly: true };
  const answer = await answerWithTools(root, tools, async (toolResults, toolRoundsLeft) => {
    const read = numberFilesRead(root, toolResults, wholeSnapshot);
    noted = withFilesRead(snapshot, wholeSnapshot, read.paths);
    const { value } = await runRole(
      explainer,
      explainModePrompt(noted),
      { ...input, toolResults: fitToolResults(read.results, allowance.lookups), toolRoundsLeft },
      { signal: options.signal, images: [...attachments.images, ...toolImages(toolResults)] },
    );
    return value;
  });
  const contents = new Map(noted.files.map((f) => [f.path, f.content] as const));
  const notes = await saveMarginNotes(
    root,
    answer.notes.flatMap((note) => {
      const content = contents.get(note.file);
      return content === undefined ? [] : [{ ...note, source: "explain" as const, content }];
    }),
    { now: options.now },
  );
  return { answer, notes };
}
