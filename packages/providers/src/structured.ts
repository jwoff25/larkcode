import { z } from "zod";
import { ProviderRequestError, type RejectedAttempt, StructuredOutputError } from "./errors.js";
import { parseLeniently } from "./lenient-parse.js";
import {
  applyRepair,
  describeIssues,
  MAX_REPAIR_ISSUES,
  MIN_REPAIR_CHARS,
  REPAIR_INSTRUCTIONS,
  RepairSchema,
  readRepair,
} from "./repair.js";
import type { Message, ModelProvider, TextRequest, TextResponse, TokenUsage, ToolResult } from "./types.js";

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
  /** See `TextRequest.maxReplyTokens`. */
  maxReplyTokens?: number;
  /** See `TextRequest.effort`. */
  effort?: "low";
  /** See `TextRequest.maxThinkingTokens`. */
  maxThinkingTokens?: number;
  signal?: AbortSignal;
  /**
   * The answer the messages ask the model to correct, when they do: an earlier answer with what is wrong with it. A
   * long one is corrected in place, from the changes the model sends, instead of written again.
   */
  draft?: unknown;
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

/** A reply that is JSON but doesn't match the schema, and is mostly right: the model corrects it in place. */
interface Draft {
  value: unknown;
  /** Empty for an earlier answer that matches the schema but has to change for another reason. */
  issues: readonly z.core.$ZodIssue[];
  /** What was wrong with the corrections sent last, when some couldn't be used; `value` has the rest. */
  unusable?: string;
}

/**
 * Asks `provider` for JSON matching `request.schema` and returns the parsed value. Invalid replies are sent back to
 * the model with the validation errors, up to `maxAttempts` calls in total. Weak models then fail loudly instead of
 * drifting quietly. For a long reply with a few problems the model is asked for the corrections only, which core
 * applies: writing it all again costs as much as the first time, and may break what was right.
 * @throws StructuredOutputError when no attempt produced a valid value.
 * @throws ProviderRequestError when a call fails. Only a reply that broke off is asked for again here: adapters retry
 *   other errors that may pass.
 */
export async function generateObject<T>(
  provider: ModelProvider,
  request: ObjectRequest<T>,
): Promise<ObjectResponse<T>> {
  let maxAttempts = request.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`maxAttempts must be a positive integer, got ${maxAttempts}`);
  }
  const { system } = request;
  // The contract goes after the request rather than in the system prompt, so a role's system prompt and request read
  // the same whatever it is asked to return, and the provider's prompt cache covers both (see `stablePrefixLength`).
  let draft = startingDraft(request.draft);
  let lastDraft = draft;
  const messages: Message[] = withPerCallText(
    request.messages,
    draft ? draftInstructions(request.schema) : schemaInstructions(request.schema),
  );
  const rejected: RejectedAttempt[] = [];
  let usage: TokenUsage = {};
  const warnings = new Set<string>();

  // Set once a reply is cut off at the output limit: a thinking model that reasons until the limit (seen with
  // DeepSeek on the Token Plan, which ignores the thinking budget) does the same on a plain retry, so the retries
  // answer without thinking first.
  let isThinkingOff = false;
  let retryReason: string | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await askTwiceIfBroken(provider, {
      system,
      messages,
      json: draft
        ? { name: `${request.name}_repair`, schema: RepairSchema }
        : { name: request.name, schema: request.schema },
      maxOutputTokens: request.maxOutputTokens,
      ...(request.maxReplyTokens === undefined ? {} : { maxReplyTokens: request.maxReplyTokens }),
      signal: request.signal,
      onReasoning: request.onReasoning,
      ...(request.effort === undefined ? {} : { effort: request.effort, maxThinkingTokens: request.maxThinkingTokens }),
      ...(isThinkingOff ? { thinking: false as const } : {}),
      ...(retryReason === undefined ? {} : { retryReason }),
    });
    usage = addUsage(usage, response.usage);
    for (const warning of response.warnings) warnings.add(warning);
    const parsed: { ok: true; value: T } | Rejection = draft
      ? parseRepair(response, draft, request.schema)
      : parseDraft(response, request.schema, lastDraft);
    if (parsed.ok) return { value: parsed.value, attempts: attempt, usage, warnings: [...warnings] };

    // Corrections that can't be used cost little, so one round of them comes on top of the attempts.
    if (parsed.draft?.unusable !== undefined && request.maxAttempts !== 1) maxAttempts++;
    if (draft) lastDraft = draft;
    draft = parsed.draft;
    retryReason = parsed.error;
    rejected.push({ text: response.text, problem: parsed.error });
    const isCutOff = response.finishReason === "length";
    if (isCutOff) isThinkingOff = true;
    // Anthropic rejects empty assistant turns, so an empty reply is shown as a placeholder. A cut-off reply isn't sent
    // back: it is only the start of an answer, and resending it fills the context the retry needs.
    const sentBack = isCutOff ? "" : response.text.trim();
    messages.push({ role: "assistant", content: sentBack || (isCutOff ? "(reply cut off)" : "(empty reply)") });
    messages.push({ role: "user", content: feedbackFor(parsed, response.text, isCutOff) });
  }
  throw new StructuredOutputError(provider.id, rejected);
}

/** The provider's reply, asked for once more when the first broke off: half an object is no use to anyone. */
async function askTwiceIfBroken(provider: ModelProvider, request: TextRequest): Promise<TextResponse> {
  try {
    return await provider.generateText(request);
  } catch (err) {
    if (!(err instanceof ProviderRequestError && err.hasBrokenOff) || request.signal?.aborted) throw err;
    return provider.generateText(request);
  }
}

/** What was wrong with a reply, with the draft to correct when only parts of it were. */
type Rejection = { ok: false; error: string; draft?: Draft };

/**
 * `parseReply`, keeping a reply that is worth correcting in place. A model asked for the whole value after its
 * corrections failed may send corrections again: they go on `lastDraft`, and never become the draft themselves.
 */
function parseDraft<T>(
  response: TextResponse,
  schema: z.ZodType<T>,
  lastDraft: Draft | undefined,
): { ok: true; value: T } | Rejection {
  const parsed = parseReply(response, schema);
  if (parsed.ok || response.finishReason === "length") return parsed;
  const json = extractJson(response.text);
  if (!json.ok) return parsed;
  if (lastDraft && readRepair(json.value)) return parseRepair(response, lastDraft, schema);
  if (response.text.length < MIN_REPAIR_CHARS) return parsed;
  return checkDraft(json.value, schema);
}

/** Applies a reply's corrections to `draft`. Also takes the whole value, which some models send anyway. */
function parseRepair<T>(
  response: TextResponse,
  draft: Draft,
  schema: z.ZodType<T>,
): { ok: true; value: T } | Rejection {
  if (response.finishReason === "length") return parseReply(response, schema) as Rejection;
  const json = extractJson(response.text);
  if (!json.ok) return unusable(draft, draft.value, json.error);
  const repair = readRepair(json.value);
  if (repair === undefined) {
    const whole = parseLeniently(schema, json.value);
    if (whole.success) return { ok: true, value: whole.data };
    const { error } = RepairSchema.safeParse(json.value);
    return unusable(
      draft,
      draft.value,
      `The corrections can't be read:\n${error ? z.prettifyError(error) : "they aren't in the shape asked for"}`,
    );
  }
  const applied = applyRepair(draft.value, repair);
  if (!applied.ok) return unusable(draft, applied.value, applied.error);
  const checked = checkDraft(applied.value, schema);
  if (checked.ok) return checked;
  // A value such as `2024` may have been meant as text.
  const asText = applyRepair(draft.value, repair, "text");
  const text = asText.ok ? parseLeniently(schema, asText.value) : undefined;
  return text?.success ? { ok: true, value: text.data } : checked;
}

/**
 * The rejection for corrections to `draft` that couldn't all be used: `value` is the draft with the others made. The
 * model gets one more go at them; after a second failure the whole value is written again.
 */
function unusable(draft: Draft, value: unknown, error: string): Rejection {
  if (draft.unusable !== undefined) return { ok: false, error };
  return { ok: false, error, draft: { value, issues: [], unusable: error } };
}

/** `value` checked against `schema`; one with few enough problems comes back as a draft to correct. */
function checkDraft<T>(value: unknown, schema: z.ZodType<T>): { ok: true; value: T } | Rejection {
  const result = parseLeniently(schema, value);
  if (result.success) return { ok: true, value: result.data };
  const { issues } = result.error;
  const isRepairable = typeof value === "object" && value !== null && issues.length <= MAX_REPAIR_ISSUES;
  return { ok: false, error: mismatch(result.error), ...(isRepairable ? { draft: { value, issues } } : {}) };
}

function mismatch(error: z.ZodError): string {
  return `The JSON does not match the schema:\n${z.prettifyError(error)}`;
}

/** `value` as a draft to correct, when there is one and it is long enough to be worth it. */
function startingDraft(value: unknown): Draft | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return JSON.stringify(value).length < MIN_REPAIR_CHARS ? undefined : { value, issues: [] };
}

/** The output contract for correcting an earlier answer. */
function draftInstructions(schema: z.ZodType): string {
  return (
    `Your answer, with the corrections made, must still match this JSON Schema:\n${jsonSchemaText(schema)}\n\n` +
    REPAIR_INSTRUCTIONS
  );
}

/** The output contract sent after the request: JSON only, matching this schema. */
export function schemaInstructions(schema: z.ZodType): string {
  return `Respond with a single JSON value that matches this JSON Schema, and nothing else: no prose, no Markdown code fences.\n${jsonSchemaText(schema)}`;
}

function jsonSchemaText(schema: z.ZodType): string {
  return JSON.stringify(z.toJSONSchema(schema, { io: "input" }));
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

/**
 * `messages` with `text` added at the end. When the last message is tool results, it goes into the last of them: with a
 * new user message, some thinking models (DeepSeek) lose their thoughts of the turns before, and the cache with them.
 */
export function withNote(messages: readonly Message[], text: string): Message[] {
  const last = messages.at(-1);
  if (last?.role !== "user" || !last.toolResults?.length || last.content !== "") return withPerCallText(messages, text);
  return [...messages.slice(0, -1), { ...last, toolResults: withResultNote(last.toolResults, text) }];
}

/** `results` with `text` at the end of the last one. */
export function withResultNote(results: readonly ToolResult[], text: string): ToolResult[] {
  return results.map((result, i) =>
    i === results.length - 1 ? { ...result, output: `${result.output}\n\n${text}` } : result,
  );
}

/** Validates one reply against `schema`, explaining any problem in words the model can act on. */
export function parseReply<T>(response: TextResponse, schema: z.ZodType<T>): ParseResult<T> {
  if (response.finishReason === "length") {
    return { ok: false, error: "Your reply was cut off at the output limit. Reply again more concisely." };
  }
  const json = extractJson(response.text);
  if (!json.ok) return json;
  const result = parseLeniently(schema, json.value);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, error: mismatch(result.error) };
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
export function withoutThinking(text: string): string {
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

/** Sent after a reply that was cut off at the output limit; the retry answers without thinking first. */
export const CUT_OFF_FEEDBACK =
  "Your last reply was cut off at the output limit before the JSON was finished, most likely while you were still " +
  "working it out. Answer now with the JSON value only: decide quickly, don't recount or second-guess, and keep " +
  "every text field short.";

/** Sent instead when the reply itself was long: it needs fewer words, not less in it. */
export const LONG_REPLY_CUT_OFF_FEEDBACK =
  "Your last reply was cut off at the output limit before the JSON was finished. Write the JSON value again from the " +
  "start, and nothing else. Leave nothing out that belongs in it: every entry, name, value and rule stays. Save room in " +
  "the wording only, with short sentences and nothing said twice.";

/** What a rejected reply is answered with: the problems, and whether to correct it in place or write it again. */
function feedbackFor({ error, draft }: Rejection, text: string, isCutOff: boolean): string {
  if (isCutOff) return text.length >= MIN_REPAIR_CHARS ? LONG_REPLY_CUT_OFF_FEEDBACK : CUT_OFF_FEEDBACK;
  if (draft?.unusable !== undefined) {
    return (
      `Some of your corrections couldn't be used:\n${error}\n\nEvery correction not named here has been made, so ` +
      `list positions may have moved. Send only the ones that are missing.\n\n${REPAIR_INSTRUCTIONS}`
    );
  }
  if (draft)
    return `Parts of your answer don't fit:\n${describeIssues(draft.value, draft.issues)}\n\n${REPAIR_INSTRUCTIONS}`;
  return `${error}\n\nSend the corrected JSON value only, the whole of it and not only what changes.`;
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
