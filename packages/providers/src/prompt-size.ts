import { z } from "zod";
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
  return Math.ceil(fractionalTokens(text));
}

/** `estimateTokens` without rounding up, to add up over the small pieces of a stream. */
export function fractionalTokens(text: string): number {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) nonAscii += 1;
  return (text.length - nonAscii) / ASCII_CHARS_PER_TOKEN + nonAscii;
}

/** About how many tokens a list of messages is, images included. */
export function estimateMessageTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const { content, images, toolCalls = [], toolResults = [] } of messages) {
    total += estimateTokens(content) + (images?.length ?? 0) * IMAGE_TOKENS;
    for (const { input } of toolCalls) total += estimateTokens(JSON.stringify(input) ?? "");
    for (const { output } of toolResults) total += estimateTokens(output);
  }
  return total;
}

/** About how many tokens a request's prompt is. */
export function estimateRequestTokens(request: Pick<TextRequest, "system" | "messages" | "tools">): number {
  const tools = (request.tools ?? []).map(({ name, description, input }) => name + description + schemaText(input));
  return estimateTokens(request.system) + estimateMessageTokens(request.messages) + estimateTokens(tools.join(""));
}

function schemaText(schema: z.ZodType): string {
  return JSON.stringify(z.toJSONSchema(schema, { io: "input" }));
}

/** About how many tokens `generateObject` adds to a request to ask for `schema`. */
export function estimateSchemaTokens(schema: Parameters<typeof schemaInstructions>[0]): number {
  return estimateTokens(schemaInstructions(schema));
}
