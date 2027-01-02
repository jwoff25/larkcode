import { t } from "@larkcode/i18n";
import {
  estimateRequestTokens,
  estimateSchemaTokens,
  estimateTokens,
  type Message,
  type ModelProvider,
} from "@larkcode/providers";
import type { z } from "zod";
import { modelName, reportActivity } from "./activity.js";
import { formatTokens } from "./token-usage.js";

/** Tokens kept free for the reply when the model's output limit isn't known. */
const DEFAULT_REPLY_TOKENS = 16_000;

/** Tokens of a prompt taken up by the role's own instructions, the output schema and the task's details. */
const INSTRUCTION_TOKENS = 8_000;

/**
 * The most the conversation takes before its older part is summarized, on a model with an ordinary context window;
 * more on a larger one (see `windowScale`).
 */
export const MAX_HISTORY_TOKENS = 24_000;

/** The most it takes on any model: it is sent again with every message. */
const LARGEST_HISTORY_TOKENS = 60_000;

/** The window the fixed limits (on history, project text and look-ups) were chosen for, and how far they grow past it. */
const ORDINARY_WINDOW = 128_000;
const MAX_WINDOW_SCALE = 4;

/**
 * How much further than on an ordinary model the limits reach on `provider`'s: 1 up to a 128k context window, growing
 * with the window to 4. Not further: models find things less well in a very full prompt, and every token costs.
 */
export function windowScale({ capabilities }: ModelProvider): number {
  return Math.min(MAX_WINDOW_SCALE, Math.max(1, capabilities.maxContext / ORDINARY_WINDOW));
}

/**
 * The least the conversation gets, however small the window: any less and nearly every message would start with
 * another summary.
 */
const MIN_HISTORY_TOKENS = 1_500;

/** How a prompt's room is split between the parts that grow with the project and the conversation. */
const SHARES = { project: 0.5, history: 0.15, lookups: 0.25 } as const;

/** The least of the shared room the project gets, however long the designs are: its file list, and the chunk's files. */
const MIN_PROJECT_SHARE = 0.1;

/** How many tokens each growing part of a prompt may take on one model. */
export interface PromptAllowance {
  /** The project's file list and contents. */
  project: number;
  /** The earlier conversation. */
  history: number;
  /** What the model looked up with tools before it answered. */
  lookups: number;
}

/**
 * How many tokens a prompt to `provider` may take: its context window, less room for the reply and for what its
 * wrappers add to every prompt (the project's instructions and skills).
 */
export async function promptRoom({ capabilities }: ModelProvider): Promise<number> {
  const { maxContext, maxOutput = DEFAULT_REPLY_TOKENS } = capabilities;
  const reply = Math.min(maxOutput, Math.floor(maxContext / 4));
  const added = (await capabilities.addedPromptTokens?.()) ?? 0;
  return Math.max(0, maxContext - reply - added);
}

/**
 * `promptRoom` split between the parts of a prompt that can be made smaller. `reserved` is what the prompt's designs
 * take: the project gives way to them, because a model can look up a file it wasn't sent, but not a design.
 */
export async function promptAllowance(provider: ModelProvider, reserved = 0): Promise<PromptAllowance> {
  const room = await promptRoom(provider);
  const shared = room - Math.min(INSTRUCTION_TOKENS, Math.floor(room / 3));
  const maxHistory = Math.min(LARGEST_HISTORY_TOKENS, MAX_HISTORY_TOKENS * windowScale(provider));
  const left = shared * (1 - SHARES.lookups) - reserved;
  return {
    project: Math.floor(Math.max(shared * MIN_PROJECT_SHARE, Math.min(shared * SHARES.project, left))),
    history: Math.floor(Math.min(maxHistory, Math.max(MIN_HISTORY_TOKENS, shared * SHARES.history))),
    lookups: Math.floor(shared * SHARES.lookups),
  };
}

/** The start of `text`, at most about `maxTokens` long, saying that it was cut. Unchanged when it fits. */
export function clipToTokens(text: string, maxTokens: number): string {
  const tokens = estimateTokens(text);
  if (tokens <= maxTokens) return text;
  return `${text.slice(0, Math.floor((text.length * maxTokens) / tokens))}\n[... cut to fit the model's context window]`;
}

/** A prompt that takes more of a model's context window than there is room for. */
export interface PromptOverflow {
  /** `<provider>:<model>`. */
  model: string;
  promptTokens: number;
  maxContext: number;
}

/**
 * Checks a prompt that is about to be sent against the model's context window. One that is too long is still sent
 * (the count is an estimate, and the user may know better), but the chat says so: many local servers cut a long prompt
 * without a word. Returns the overflow, or undefined when the prompt fits.
 */
export async function checkPromptFits(
  provider: ModelProvider,
  request: { system: string; messages: readonly Message[]; schema: z.ZodType },
): Promise<PromptOverflow | undefined> {
  const asked = estimateRequestTokens(request) + estimateSchemaTokens(request.schema);
  if (asked <= (await promptRoom(provider))) return undefined;
  const added = (await provider.capabilities.addedPromptTokens?.()) ?? 0;
  const overflow = { model: provider.id, promptTokens: asked + added, maxContext: provider.capabilities.maxContext };
  // One line per model, however many calls overflow in a step.
  reportActivity({ key: `context-full:${provider.id}`, message: contextHint(overflow), done: true, isNote: true });
  return overflow;
}

/** What to do about a prompt that is too long, for the user. */
export function contextHint({ model, promptTokens, maxContext }: PromptOverflow): string {
  return t`This request is about ${formatTokens(promptTokens)} tokens, which leaves too little of ${modelName(model)}'s ${formatTokens(maxContext)} context window for its reply, so it may miss some of it. If the model can take more, raise its context size in Settings; otherwise choose a model with a larger one.`;
}
