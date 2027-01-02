import { t, textOf } from "@larkcode/i18n";
import {
  generateObject,
  type Message,
  type MessageImage,
  type ModelProvider,
  type ObjectResponse,
  ProviderRequestError,
  StructuredOutputError,
} from "@larkcode/providers";
import { ROLE_LABELS, type Role } from "@larkcode/schema";
import type { z } from "zod";
import { reportingCalls } from "./activity.js";
import { checkPromptFits, contextHint } from "./context-window.js";
import { LarkCodeError } from "./errors.js";

/** One model role's prompt: its instructions, how its input becomes messages, and the schema its output must match. */
export interface RolePrompt<TInput, TOutput> {
  role: Role;
  /** Short identifier for the output, such as `plan`. Some APIs show it to the model. */
  name: string;
  system: string;
  schema: z.ZodType<TOutput>;
  /**
   * The input as messages. String fields named `spec` and `lld` (the two designs) are summarized first when the prompt
   * wouldn't fit the model's context window (see `fitInput`).
   */
  render(input: TInput): Message[];
  /**
   * The earlier answer that `render`'s messages ask to have corrected, if they do. A long one is corrected in place,
   * from the changes the model sends, instead of written again (see `ObjectRequest.draft`).
   */
  draftOf?(input: TInput): TOutput | undefined;
}

/**
 * Added to a role's instructions (see `thinkingRule`). Some thinking models (Qwen, DeepSeek) otherwise reason in circles ("wait, but...",
 * "actually...") for minutes before they answer, which made planning and chunking slow.
 */
export const DECISIVE_THINKING_RULE =
  "Think efficiently. Everything you need is in this request: work from it, and don't speculate about files or " +
  "output you can't see. Decide each question once, from the facts given, and move on; don't reopen a decision " +
  "you have made unless a fact here contradicts it. Don't draft the answer or any code in your thoughts: you would " +
  "write it twice. Once you know what to answer, stop thinking and answer.";

/** The part of `DECISIVE_THINKING_RULE` that suits a model that paces its own thinking (see `thinksFreely`). */
export const GROUNDED_RULE =
  "Everything you need is in this request: work from it, and don't guess about files or output you can't see.";

/** How `provider`'s model is told to think: to be quick, unless it paces itself or the user asked it to think hard. */
export function thinkingRule({ capabilities }: ModelProvider): string {
  return capabilities.thinksFreely ? GROUNDED_RULE : DECISIVE_THINKING_RULE;
}

/**
 * The longest reply of the explainer. Its longest useful one took 17,000 tokens, and one that never came to an end
 * took seven minutes to reach the model's own limit of 128,000 and more.
 */
const MAX_EXPLAINER_REPLY_TOKENS = 32_000;

/** Per-call options for `callRole`. */
export interface CallRoleOptions {
  signal?: AbortSignal;
  /** Total attempts at valid output; see `generateObject`. */
  maxAttempts?: number;
  /** Images the user attached, sent with the prompt's last user message. */
  images?: readonly MessageImage[];
  /** The earlier answer to correct, from the prompt's `draftOf`. */
  draft?: unknown;
  /** `low` where thinking longer finds no more; see `TextRequest.effort`. */
  effort?: "low";
  /** See `TextRequest.maxThinkingTokens`. */
  maxThinkingTokens?: number;
}

/**
 * Sends `messages` to `prompt`'s role and returns its schema-validated output. `runRole` is what steps use: it also
 * renders the input, fits it to the model's context window and lets the role explore.
 * @throws LarkCodeError when the call fails or the model never produces valid output.
 */
export async function callRole<TInput, TOutput>(
  provider: ModelProvider,
  prompt: RolePrompt<TInput, TOutput>,
  messages: readonly Message[],
  options: CallRoleOptions = {},
): Promise<ObjectResponse<TOutput>> {
  const request = {
    system: `${prompt.system}\n\n${thinkingRule(provider)}`,
    messages: withImages(messages, options.images ?? []),
  };
  const overflow = await checkPromptFits(provider, { ...request, schema: prompt.schema });
  try {
    return await generateObject(reportingCalls(provider, prompt.role), {
      ...request,
      name: prompt.name,
      schema: prompt.schema,
      maxAttempts: options.maxAttempts,
      signal: options.signal,
      draft: options.draft,
      effort: options.effort,
      maxThinkingTokens: options.maxThinkingTokens,
      ...(prompt.role === "explainer" ? { maxReplyTokens: MAX_EXPLAINER_REPLY_TOKENS } : {}),
    });
  } catch (err) {
    const imageHint =
      err instanceof ProviderRequestError && (options.images?.length ?? 0) > 0
        ? t` The message had images attached: if this model can't read images, choose one that can for the ${textOf(ROLE_LABELS[prompt.role])} role in Settings, or send the message without them.`
        : "";
    throw roleFailure(prompt.role, err, `${imageHint}${overflow === undefined ? "" : ` ${contextHint(overflow)}`}`);
  }
}

/** A failed model call as an error for the user, with `hint` after what went wrong; any other error as it is. */
export function roleFailure(role: Role, err: unknown, hint = ""): unknown {
  if (!(err instanceof ProviderRequestError || err instanceof StructuredOutputError)) return err;
  return new LarkCodeError(t`The ${textOf(ROLE_LABELS[role])} model failed. ${err.message}${hint}`, { cause: err });
}

/** `messages` with `images` added to the last user message, which is the one that carries the user's request. */
export function withImages(messages: readonly Message[], images: readonly MessageImage[]): Message[] {
  if (images.length === 0) return [...messages];
  const last = messages.findLastIndex((m) => m.role === "user");
  if (last === -1) throw new Error("withImages: the prompt has no user message to attach the images to");
  return messages.map((m, i) => (i === last ? { ...m, images: [...(m.images ?? []), ...images] } : m));
}
