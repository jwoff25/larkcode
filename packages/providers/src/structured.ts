import { z } from "zod";
import { type RejectedAttempt, StructuredOutputError } from "./errors.js";
import type { Message, ModelProvider, TextResponse, TokenUsage } from "./types.js";

/** Attempts per `generateObject` call: the first try plus two retries with feedback. */
export const DEFAULT_MAX_ATTEMPTS = 3;

/** A request for a value of type `T`, validated by `schema`. */
export interface ObjectRequest<T> {
  /** Short identifier for the output, such as `plan`. Some APIs show it to the model. */
  name: string;
  schema: z.ZodType<T>;
  system: string;
  messages: readonly Message[];
  /** Total attempts, including the first. Defaults to `DEFAULT_MAX_ATTEMPTS`. */
  maxAttempts?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** Receives the model's reasoning as it streams, on every attempt (see `TextRequest.onReasoning`). */
  onReasoning?: (delta: string) => void;
}

/** A validated value plus what it cost to get. */
export interface ObjectResponse<T> {
  value: T;
  /** How many model calls it took; 1 means the first reply was valid. */
  attempts: number;
  /** Summed over every attempt. */
  usage: TokenUsage;
  /** Distinct warnings from every attempt (see `TextResponse.warnings`). */
  warnings: string[];
}

/** Parse outcome for one reply; `error` is written for the model, since it is sent back as retry feedback. */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Asks `provider` for JSON matching `request.schema` and returns the parsed value. Invalid replies are sent back to
 * the model with the validation errors, up to `maxAttempts` calls in total. Weak models then fail loudly instead of
 * drifting quietly.
 * @throws StructuredOutputError when no attempt produced a valid value.
 * @throws ProviderRequestError when a call fails; API errors are not retried here (adapters retry transient ones).
 */
export async function generateObject<T>(
  provider: ModelProvider,
  request: ObjectRequest<T>,
): Promise<ObjectResponse<T>> {
  const maxAttempts = request.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be a positive integer, got ${maxAttempts}`);
  }
  const { system } = request;
  // The contract goes after the request rather than in the system prompt, so a role's system prompt and request read
  // the same whatever it is asked to return, and the provider's prompt cache covers both (see `stablePrefixLength`).
  const messages: Message[] = withPerCallText(request.messages, schemaInstructions(request.schema));
  const rejected: RejectedAttempt[] = [];
  let usage: TokenUsage = {};
  const warnings = new Set<string>();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await provider.generateText({
      system,
      messages,
      json: { name: request.name, schema: request.schema },
      maxOutputTokens: request.maxOutputTokens,
      signal: request.signal,
      onReasoning: request.onReasoning,
    });
    usage = addUsage(usage, response.usage);
    for (const warning of response.warnings) warnings.add(warning);
    const parsed = parseReply(response, request.schema);
    if (parsed.ok) return { value: parsed.value, attempts: attempt, usage, warnings: [...warnings] };

    rejected.push({ text: response.text, problem: parsed.error });
    // Anthropic rejects empty assistant turns, so an empty reply is shown as a placeholder.
    messages.push({ role: "assistant", content: response.text.trim() || "(empty reply)" });
    messages.push({ role: "user", content: retryFeedback(parsed.error) });
  }
  throw new StructuredOutputError(provider.id, rejected);
}

/** The output contract sent after the request: JSON only, matching this schema. */
export function schemaInstructions(schema: z.ZodType): string {
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema, { io: "input" }));
  return `Respond with a single JSON value that matches this JSON Schema, and nothing else: no prose, no Markdown code fences.\n${jsonSchema}`;
}

/**
 * `messages` with `text` added to the end of the last user message, as text that changes from call to call: the
 * message's `stablePrefixLength` keeps marking where the request itself ends, so prompt caching still covers it.
 */
export function withPerCallText(messages: readonly Message[], text: string): Message[] {
  const last = messages.findLastIndex((m) => m.role === "user");
  if (last === -1) return [...messages, { role: "user", content: text, stablePrefixLength: 0 }];
  return messages.map((m, i) =>
    i === last
      ? { ...m, content: `${m.content}\n\n${text}`, stablePrefixLength: m.stablePrefixLength ?? m.content.length }
      : m,
  );
}

/** Validates one reply against `schema`, explaining any problem in words the model can act on. */
export function parseReply<T>(response: TextResponse, schema: z.ZodType<T>): ParseResult<T> {
  if (response.finishReason === "length") {
    return { ok: false, error: "Your reply was cut off at the output limit. Reply again more concisely." };
  }
  const json = extractJson(response.text);
  if (!json.ok) return json;
  const result = schema.safeParse(json.value);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, error: `The JSON does not match the schema:\n${z.prettifyError(result.error)}` };
}

/**
 * Reads a JSON value from model text. Tolerates what models commonly wrap around it: surrounding whitespace, a
 * Markdown code fence, a sentence before and after the object, or reasoning in `<think>` tags before it (MiniMax and
 * some local models put their thinking in the reply itself).
 */
export function extractJson(text: string): ParseResult<unknown> {
  const trimmed = withoutThinking(text).trim();
  if (trimmed === "") return { ok: false, error: "The reply was empty. Reply with the JSON value." };
  const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(trimmed)?.[1];
  const candidates = [fenced ?? trimmed, outermostObject(trimmed)];
  for (const candidate of candidates) {
    const parsed = candidate === undefined ? undefined : tryParseJson(candidate);
    if (parsed) return parsed;
  }
  return { ok: false, error: "The reply is not valid JSON. Reply with only the JSON value." };
}

/** `text` without leading `<think>…</think>` blocks; an unclosed one (a reply cut off mid-thought) is left as it is. */
function withoutThinking(text: string): string {
  return text.replace(/^(?:\s*<think>[\s\S]*?<\/think>)+/, "");
}

function tryParseJson(text: string): { ok: true; value: unknown } | undefined {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

function outermostObject(text: string): string | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start !== -1 && end > start ? text.slice(start, end + 1) : undefined;
}

function retryFeedback(problem: string): string {
  return `${problem}\n\nSend the corrected JSON value only.`;
}

/** Sums token counts; a count stays undefined only while no call has reported it. */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: addCounts(a.inputTokens, b.inputTokens),
    outputTokens: addCounts(a.outputTokens, b.outputTokens),
    cacheReadTokens: addCounts(a.cacheReadTokens, b.cacheReadTokens),
    cacheWriteTokens: addCounts(a.cacheWriteTokens, b.cacheWriteTokens),
  };
}

function addCounts(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}
