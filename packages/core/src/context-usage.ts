import { resolve } from "node:path";
import { contextWindowOf } from "@larkcode/providers";
import type { Chat, Config, LogEvent, Role } from "@larkcode/schema";
import { splitAtSummary } from "./chat-history.js";
import { withKnownWindows } from "./model-windows.js";
import { HarnessStore } from "./store.js";

/** The calls that answer a chat message: the planner's read of it, or the explainer's answer in explain mode. */
const CHAT_CALLS: readonly string[] = ["chat_triage", "explain_mode"];

/** How much of a role's context window its latest prompt took. */
export interface ContextUse {
  role: Role;
  /** The role's model now, as `<provider>:<model>`. */
  model: string;
  promptTokens: number;
  maxContext: number;
  /** True when the provider reported no count, so `promptTokens` is LarkCode's estimate. */
  isEstimate: boolean;
}

/** What fills the models' context windows, for the meter. */
export interface ContextUsage {
  /** The latest chat message's prompt, or null before the first one. */
  chat: ContextUse | null;
  /** The latest prompt of each role, in the order the roles first ran. */
  byRole: ContextUse[];
  /** The current task's earlier turns: how many the models get as a summary, and how many in full. */
  conversation: { summarizedTurns: number; recentTurns: number };
}

/**
 * Works out the context meter from what LarkCode's state holds. Windows come from the config as it is now, so a model
 * or a context size changed in Settings counts at once. Pure.
 */
export function contextUsage(config: Config, events: readonly LogEvent[], chat: Chat): ContextUsage {
  let chatUse: ContextUse | null = null;
  const byRole = new Map<Role, ContextUse>();
  for (const event of events) {
    if (event.type !== "model-call") continue;
    const use = toContextUse(config, event);
    if (!use) continue;
    byRole.set(event.role, use);
    if (CHAT_CALLS.includes(event.name)) chatUse = use;
  }
  const { summarized, recent } = splitAtSummary(chat);
  return {
    chat: chatUse,
    byRole: [...byRole.values()],
    conversation: { summarizedTurns: summarized.length, recentTurns: recent.length },
  };
}

function toContextUse(config: Config, event: Extract<LogEvent, { type: "model-call" }>): ContextUse | undefined {
  const ref = config.models[event.role];
  if (!ref) return undefined;
  const maxContext = contextWindowOf(ref);
  const { inputTokens, promptTokens: estimate } = event;
  // A local server that cut the prompt to its window reports only what was left, so an estimate over the window wins.
  const isCut = estimate !== undefined && estimate > maxContext && (inputTokens ?? 0) <= maxContext;
  const reported = isCut ? undefined : inputTokens;
  const promptTokens = reported ?? estimate;
  if (promptTokens === undefined) return undefined;
  return {
    role: event.role,
    model: `${ref.provider}:${ref.model}`,
    promptTokens,
    maxContext,
    isEstimate: reported === undefined,
  };
}

/**
 * What fills the project's models' context windows. Changes nothing.
 * @throws HarnessValidationError when LarkCode's state has a bad file.
 */
export async function readContextUsage(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<ContextUsage> {
  const store = new HarnessStore(resolve(projectRoot));
  const [config, events, chat] = await Promise.all([store.readConfig(), store.readLog(), store.readChat()]);
  return contextUsage(await withKnownWindows(config, env), events, chat);
}

/** The share of the window a prompt took, as a whole percentage; over 100 when it didn't fit. */
export function contextPercent({ promptTokens, maxContext }: Pick<ContextUse, "promptTokens" | "maxContext">): number {
  return Math.round((promptTokens / maxContext) * 100);
}
