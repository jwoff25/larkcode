import { schemaInstructions } from "./structured.js";
import type { Message, TextRequest } from "./types.js";

/**
 * Characters per token assumed for ASCII text: English prose runs at about four and code nearer three, so this errs a
 * little high on most prompts.
 */
const ASCII_CHARS_PER_TOKEN = 3.6;

/** Tokens assumed for one image: about what the providers charge for a full-size screenshot. */
const IMAGE_TOKENS = 1_600;

/**
 * About how many tokens `text` is, without a tokenizer (each provider has its own). Characters outside ASCII, such as
 * Chinese, count as one token each.
 */
export function estimateTokens(text: string): number {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) nonAscii += 1;
  return Math.ceil((text.length - nonAscii) / ASCII_CHARS_PER_TOKEN + nonAscii);
}

/** About how many tokens a list of messages is, images included. */
export function estimateMessageTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const { content, images } of messages) total += estimateTokens(content) + (images?.length ?? 0) * IMAGE_TOKENS;
  return total;
}

/** About how many tokens a request's prompt is. */
export function estimateRequestTokens(request: Pick<TextRequest, "system" | "messages">): number {
  return estimateTokens(request.system) + estimateMessageTokens(request.messages);
}

/** About how many tokens `generateObject` adds to a request to ask for `schema`. */
export function estimateSchemaTokens(schema: Parameters<typeof schemaInstructions>[0]): number {
  return estimateTokens(schemaInstructions(schema));
}
