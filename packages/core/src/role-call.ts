import {
  generateObject,
  type Message,
  type MessageImage,
  type ModelProvider,
  type ObjectResponse,
  ProviderRequestError,
  StructuredOutputError,
} from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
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
}

/**
 * Added to every role's instructions. Thinking models (Qwen, DeepSeek) otherwise reason in circles ("wait, but...",
 * "actually...") for minutes before they answer, which made planning and chunking slow.
 */
export const DECISIVE_THINKING_RULE =
  "Think efficiently. Everything you need is in this request: work from it, and don't speculate about files or " +
  "output you can't see. Decide each question once, from the facts given, and move on; don't reopen a decision " +
  "you have made unless a fact here contradicts it. Once you know what to answer, stop thinking and answer.";

/** Per-call options for `callRole`. */
export interface CallRoleOptions {
  signal?: AbortSignal;
  /** Total attempts at valid output; see `generateObject`. */
  maxAttempts?: number;
  /** Images the user attached, sent with the prompt's last user message. */
  images?: readonly MessageImage[];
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
    system: `${prompt.system}\n\n${DECISIVE_THINKING_RULE}`,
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
    });
  } catch (err) {
    if (err instanceof ProviderRequestError || err instanceof StructuredOutputError) {
      const imageHint =
        err instanceof ProviderRequestError && (options.images?.length ?? 0) > 0
          ? " The message had images attached: if this model can't read images, choose one that can for the " +
            `${prompt.role} role in Settings, or send the message without them.`
          : "";
      const sizeHint = overflow === undefined ? "" : ` ${contextHint(overflow)}`;
      throw new LarkCodeError(`The ${prompt.role} model failed. ${err.message}${imageHint}${sizeHint}`, { cause: err });
    }
    throw err;
  }
}

/** `messages` with `images` added to the last user message, which is the one that carries the user's request. */
export function withImages(messages: readonly Message[], images: readonly MessageImage[]): Message[] {
  if (images.length === 0) return [...messages];
  const last = messages.findLastIndex((m) => m.role === "user");
  if (last === -1) throw new Error("withImages: the prompt has no user message to attach the images to");
  return messages.map((m, i) => (i === last ? { ...m, images: [...(m.images ?? []), ...images] } : m));
}
