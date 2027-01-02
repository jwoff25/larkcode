import { t } from "@larkcode/i18n";
import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import { type Chat, type ChatSummary, type ChatTurn, MAX_CHAT_SUMMARY, type Role } from "@larkcode/schema";
import { narrate } from "./activity.js";
import { attachmentNote } from "./attachments.js";
import { codeSelectionNote } from "./code-selection.js";
import { summarize } from "./compaction.js";
import { clipToTokens, promptAllowance } from "./context-window.js";
import { LarkCodeError } from "./errors.js";
import type { HarnessStore } from "./store.js";

/** An earlier exchange, for context: a message the user sent, or a button they pressed (`user` says which). */
export interface ChatHistoryEntry {
  user: string;
  reply: string;
}

/** The earlier conversation as the models get it: a summary of its older part, if it has one, then the rest in full. */
export interface Conversation {
  summary: string | undefined;
  recent: readonly ChatHistoryEntry[];
}

/** Of the tokens the conversation may take: the share its recent turns keep once the older ones are summarized. */
const RECENT_SHARE = 0.5;
/** The share the summary may take. */
const SUMMARY_SHARE = 0.25;
/** A conversation shorter than this isn't worth a summary: it would save next to nothing. */
const MIN_COMPACT_TOKENS = 400;
/** The most one message, or one reply, may take. */
const ENTRY_SHARE = 0.2;

/**
 * Turns as prompt context: messages and button presses alike, since a press (Approve HLD, Draft a full plan) moves the
 * session as surely as a message, and a model shown only the messages thinks it never happened. An earlier message's
 * attachments are named but not sent again.
 */
export function chatHistory(turns: readonly ChatTurn[]): ChatHistoryEntry[] {
  return currentTaskTurns(turns).map((turn) => ({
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
 * The turns since the task last started over (from the turn that did it): what came before is about a task that no
 * longer exists, and models shown it latch on to its specs, plans and approvals.
 */
export function currentTaskTurns(turns: readonly ChatTurn[]): readonly ChatTurn[] {
  const start = turns.findLastIndex((turn) => turn.startsOver === true);
  return start === -1 ? turns : turns.slice(start);
}

/**
 * The current task's turns that `chat.summary` stands in for, and those after it, which are sent in full. Turns that
 * only compacted or cleared the conversation are in neither.
 */
export function splitAtSummary(chat: Chat): {
  summary: ChatSummary | undefined;
  summarized: readonly ChatTurn[];
  recent: readonly ChatTurn[];
} {
  const turns = currentTaskTurns(chat.turns).filter((turn) => turn.route !== "context");
  const through = chat.summary === undefined ? 0 : turnNumber(chat.summary.through);
  const count = turns.filter((turn) => turnNumber(turn.id) <= through).length;
  // A summary that covers none of these turns is about an earlier task.
  if (count === 0) return { summary: undefined, summarized: [], recent: turns };
  return { summary: chat.summary, summarized: turns.slice(0, count), recent: turns.slice(count) };
}

/** A turn's number, from its id (`t12`). */
export function turnNumber(id: string): number {
  return Number(id.slice(1));
}

/** The conversation as prompt text, or undefined when nothing was said yet. */
export function renderConversation({ summary, recent }: Conversation): string | undefined {
  const parts = [
    ...(summary === undefined ? [] : [`A summary of the older part of the conversation:\n${summary}`]),
    ...(recent.length === 0 ? [] : [`The conversation so far, oldest first:\n${renderEntries(recent)}`]),
  ];
  return parts.length === 0 ? undefined : parts.join("\n\n");
}

/** How many of the newest exchanges `latestMessages` takes. */
const LATEST_ENTRIES = 2;

/** The last exchanges as plain text: what a short follow-up ("now make it blue") is most likely about. */
export function latestMessages({ recent }: Conversation): string {
  return renderEntries(recent.slice(-LATEST_ENTRIES));
}

function renderEntries(entries: readonly ChatHistoryEntry[]): string {
  return entries.map((entry) => `User: ${entry.user}\nLarkCode: ${entry.reply}`).join("\n\n");
}

/** What `loadConversation` needs. */
export interface LoadConversationOptions {
  store: HarnessStore;
  chat: Chat;
  /** The model about to be sent the conversation, which also writes the summary, as `role`. */
  provider: ModelProvider;
  role: Role;
  signal?: AbortSignal;
}

/**
 * The current task's conversation for `provider`. Once it takes more of the model's context window than its share, the
 * older turns are summarized and the summary is saved in `chat.json`, so later messages reuse it and only add to it
 * when the conversation outgrows its share again. The turns themselves stay in the chat for the user. When the summary
 * can't be written, the oldest turns are left out of this message only.
 */
export async function loadConversation(options: LoadConversationOptions): Promise<Conversation> {
  const { chat, provider, signal } = options;
  const { history: limit } = await promptAllowance(provider);
  const { summary, recent } = splitAtSummary(chat);
  const entries = clippedHistory(recent, limit);
  const whole: Conversation = { summary: summary?.text, recent: entries };
  if (conversationTokens(whole) <= limit) return whole;

  const keptCount = countNewestWithin(entries, limit * RECENT_SHARE);
  const kept = entries.slice(entries.length - keptCount);
  const older = entries.slice(0, entries.length - keptCount);
  const lastOlder = recent[older.length - 1];
  // The summary alone is over its share (it was written for a model with a larger window): shorten just that.
  const through = lastOlder?.id ?? summary?.through;
  if (through === undefined) return whole;
  narrate(
    t`This conversation is getting long, so I'm summarizing the older messages to make room. They stay in the chat for you.`,
  );
  try {
    const text = await saveSummary(options, {
      through,
      conversation: { summary: summary?.text, recent: older },
      maxTokens: Math.floor(limit * SUMMARY_SHARE),
    });
    return { summary: text, recent: kept };
  } catch (err) {
    if (signal?.aborted || !(err instanceof LarkCodeError)) throw err;
    narrate(t`I couldn't summarize them, so I'm answering without the oldest ones this time. ${err.message}`);
    const room = limit * SUMMARY_SHARE;
    return { summary: summary && clipToTokens(summary.text, room), recent: kept };
  }
}

/** What `compactConversation` needs. */
export interface CompactConversationOptions extends LoadConversationOptions {
  /** What the summary should keep above all, in the user's words. */
  focus?: string;
}

/** What compacting did: how many exchanges the summary now covers, and the conversation's size before and after. */
export interface CompactedConversation {
  turns: number;
  tokensBefore: number;
  tokensAfter: number;
}

/**
 * Summarizes the whole of the current task's conversation now, because the user asked to, instead of waiting for it to
 * outgrow its share (see `loadConversation`). The turns stay in the chat. Undefined, with nothing changed, when the
 * conversation is too short to gain from it or is already a summary.
 * @throws LarkCodeError when the model can't write the summary.
 */
export async function compactConversation(
  options: CompactConversationOptions,
): Promise<CompactedConversation | undefined> {
  const { history: limit } = await promptAllowance(options.provider);
  const { summary, summarized, recent } = splitAtSummary(options.chat);
  const through = recent.at(-1)?.id;
  const conversation: Conversation = { summary: summary?.text, recent: clippedHistory(recent, limit) };
  const tokensBefore = conversationTokens(conversation);
  if (through === undefined || tokensBefore < MIN_COMPACT_TOKENS) return undefined;
  const text = await saveSummary(options, {
    through,
    conversation,
    maxTokens: Math.floor(Math.min(limit * SUMMARY_SHARE, tokensBefore / 2)),
    focus: options.focus,
  });
  return {
    turns: summarized.length + recent.length,
    tokensBefore,
    tokensAfter: conversationTokens({ summary: text, recent: [] }),
  };
}

/** Has the model summarize `conversation`, and saves that as what stands in for the turns up to `through`. */
async function saveSummary(
  { store, provider, role, signal }: LoadConversationOptions,
  request: { through: string; conversation: Conversation; maxTokens: number; focus?: string },
): Promise<string> {
  const { through, conversation, maxTokens, focus } = request;
  const summary = await summarize({
    provider,
    role,
    what: "the earlier part of a conversation between a user and LarkCode",
    text: renderConversation(conversation) ?? "",
    maxTokens,
    focus,
    signal,
  });
  const text = summary.slice(0, MAX_CHAT_SUMMARY);
  await store.writeChat({ ...(await store.readChat()), summary: { through, text } });
  return text;
}

/** `turns` as prompt context, each message and reply cut to its share of `limit` tokens. */
function clippedHistory(turns: readonly ChatTurn[], limit: number): ChatHistoryEntry[] {
  return chatHistory(turns).map(({ user, reply }) => ({
    user: clipToTokens(user, limit * ENTRY_SHARE),
    reply: clipToTokens(reply, limit * ENTRY_SHARE),
  }));
}

function conversationTokens(conversation: Conversation): number {
  return estimateTokens(renderConversation(conversation) ?? "");
}

/** How many of the newest entries fit in `maxTokens` together. */
function countNewestWithin(entries: readonly ChatHistoryEntry[], maxTokens: number): number {
  let total = 0;
  let count = 0;
  for (const entry of entries.toReversed()) {
    total += estimateTokens(renderEntries([entry]));
    if (total > maxTokens) break;
    count += 1;
  }
  return count;
}
