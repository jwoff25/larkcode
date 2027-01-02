import { createHash } from "node:crypto";
import { t } from "@larkcode/i18n";
import { assertNever, type ThinkingEffort } from "@larkcode/schema";
import {
  APICallError,
  asSchema,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  type OutputInterface,
  RetryError,
  streamText,
  type TextPart,
  type ToolSet,
  TypeValidationError,
  tool,
  type Warning,
} from "ai";
import { z } from "zod";
import { BlankRun, closeJson } from "./blank-run.js";
import { errorMessage, ProviderRequestError } from "./errors.js";
import { InlineThoughts } from "./inline-thoughts.js";
import { estimateRequestTokens, fractionalTokens } from "./prompt-size.js";
import { withNote, withPerCallText } from "./structured.js";
import type {
  FinishReason,
  JsonResponseFormat,
  Message,
  ModelCapabilities,
  ModelProvider,
  TextRequest,
  TextResponse,
  ToolCall,
  ToolDefinition,
} from "./types.js";

/**
 * How long a model call may go without sending anything (no reply yet, or a pause mid-reply) before it is aborted.
 * Replies stream, so a slow thinking model that keeps producing reasoning or text never hits it.
 */
export const DEFAULT_TIMEOUT_MS = 180_000;

/** The most one model call may take in all, however steadily it streams, including the SDK's own retries. */
export const MAX_REQUEST_MS = 30 * 60_000;

/** Retries the AI SDK makes, with backoff, for transient API errors such as 429, 5xx and dropped connections. */
const TRANSIENT_RETRIES = 2;

/** What a reply ends with when the stream stopped without the API saying it was done. */
const INCOMPLETE_REASONS: ReadonlySet<FinishReason> = new Set(["interrupted", "other", "error"]);

type ProviderOptions = Parameters<typeof streamText>[0]["providerOptions"];

/** What `createAiSdkProvider` needs to wrap an AI SDK model. */
export interface AiSdkProviderOptions {
  id: string;
  model: LanguageModel;
  capabilities: ModelCapabilities;
  /** Passed through to the AI SDK as `providerOptions`. */
  providerOptions?: ProviderOptions;
  /**
   * Used instead of `providerOptions` for a request with `thinking: false`: what turns thinking off, or down as far as
   * the model lets it. Tried in order, since a server may refuse a setting its model doesn't know; when all are, the
   * request goes without. Unset or empty where a model has no such setting.
   */
  quickOptions?: readonly NonNullable<ProviderOptions>[];
  /** Treats every request as one with `thinking: false`. */
  isAlwaysQuick?: boolean;
  /**
   * About how many tokens the model may think before it answers. A model that reaches it is stopped and asked again
   * with what it thought so far and `quickOptions`, for APIs that have no limit of their own or ignore it. The second
   * request is never stopped. Given about how many tokens the prompt is, since that is what stopping costs: it is sent
   * again, and rarely from the cache. `isCached` says that it will be (see `TextRequest.keepsCache`). Needs a model that streams its reasoning; unset, nothing is stopped.
   */
  thinkingLimit?: (promptTokens: number, isCached: boolean) => number;
  /**
   * How hard the model thinks. The SDK turns it into each API's own setting, and into the nearest level a model it
   * knows supports. Unset leaves the model's default.
   */
  effort?: ThinkingEffort;
  /** Overrides `DEFAULT_TIMEOUT_MS`: how long the call may go without sending anything. */
  timeoutMs?: number;
  /** Overrides `MAX_REQUEST_MS`, for tests. */
  maxRequestMs?: number;
  /** Output limit for requests that don't set `maxOutputTokens`. Unset leaves the SDK's per-model default. */
  defaultMaxOutputTokens?: number;
  /**
   * For APIs that cache a prompt only where the request marks it (Anthropic): the provider options that mark a
   * cache breakpoint. Set, the system prompt and the stable part of the first and last user messages are marked (see
   * `Message.stablePrefixLength`). Unset, nothing is marked; APIs that cache repeated prefixes on their own (OpenAI,
   * DeepSeek, Qwen) need no marks.
   */
  cacheMarker?: ProviderOptions;
  /**
   * For OpenAI: names each conversation in `prompt_cache_key`, so its requests go to the servers that hold its cached
   * prompt. Without it, most steps of one chunk missed the cache although each began exactly like the one before.
   */
  usesCacheKey?: boolean;
  /** A plain-language message for an API error this provider knows, or undefined for the error's own message. */
  explainError?: (err: unknown) => string | undefined;
  /** Fails a reply whose stream ended before the API said it was complete, instead of returning what arrived. */
  requiresCompletion?: boolean;
}

/**
 * Wraps a Vercel AI SDK language model as a `ModelProvider`. The SDK stays behind this one file, so it can be
 * swapped out without touching core.
 */
export function createAiSdkProvider(options: AiSdkProviderOptions): ModelProvider {
  const { id, model, providerOptions } = options;
  const capabilities: ModelCapabilities = {
    ...options.capabilities,
    ...(options.defaultMaxOutputTokens === undefined ? {} : { maxOutput: options.defaultMaxOutputTokens }),
  };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const quickOptions = options.quickOptions ?? [];
  /** Which of `quickOptions` the model takes; their number when it takes none. Known once one has worked. */
  let accepted = 0;

  function optionsFor(request: TextRequest, quick: ProviderOptions): ProviderOptions {
    const chosen = quick ?? providerOptions;
    if (!options.usesCacheKey) return chosen;
    return { ...chosen, openai: { ...chosen?.openai, promptCacheKey: conversationKey(request) } };
  }

  async function generate(request: TextRequest): Promise<TextResponse> {
    if (request.thinking === false || options.isAlwaysQuick) return generateQuickly(request);
    const response = await attempt(request, { thinkingLimit: limitFor(request) });
    if (!("stoppedThinking" in response)) return response;
    const stopped = { thoughts: response.stoppedThinking, inputTokens: estimateRequestTokens(request) };
    return answerFrom(stopped, request);
  }

  function limitFor(request: TextRequest): number | undefined {
    const limit = options.thinkingLimit?.(estimateRequestTokens(request), request.keepsCache === true);
    return limit === undefined ? undefined : Math.min(limit, request.maxThinkingTokens ?? limit);
  }

  /** One call with the model thinking as little as it can. */
  async function generateQuickly(request: TextRequest): Promise<TextResponse> {
    for (let i = accepted; ; i++) {
      const quick = quickOptions[i];
      try {
        const response = (await attempt({ ...request, thinking: false }, { quick })) as TextResponse;
        accepted = i;
        return response;
      } catch (err) {
        if (quick === undefined || !mayBeSetting(err)) throw err;
      }
    }
  }

  /** Asks again after the model thought up to its limit, for an answer that builds on those thoughts. */
  async function answerFrom(stopped: Stopped, request: TextRequest): Promise<TextResponse> {
    const note = stopThinkingNote(stopped.thoughts, request.tools !== undefined);
    const messages = request.keepsCache ? withNote(request.messages, note) : withPerCallText(request.messages, note);
    return withStopped(await generateQuickly({ ...request, messages }), stopped);
  }

  /** `response` with what the calls stopped before it cost, and their thoughts in its turn. */
  function withStopped(response: TextResponse, { thoughts, inputTokens }: Stopped): TextResponse {
    const { usage, turn } = response;
    const thoughtTokens = Math.ceil(fractionalTokens(thoughts));
    return {
      ...response,
      // The stopped call reports no usage, but its thinking is billed.
      usage: { ...usage, outputTokens: (usage.outputTokens ?? 0) + thoughtTokens },
      // Its input isn't added: callers read `inputTokens` as the size of the prompt.
      stopped: { inputTokens, outputTokens: thoughtTokens },
      // Sent back with the tools' results, so the model doesn't think it all through again.
      ...(turn === undefined ? {} : { turn: withThoughts(turn as ModelMessage[], thoughts) }),
    };
  }

  /**
   * One call, with `quick` in place of the usual provider options. With `thinkingLimit`, a model that thinks past it is
   * stopped, and only its thoughts are returned.
   */
  async function attempt(
    request: TextRequest,
    { thinkingLimit, quick }: { thinkingLimit?: number; quick?: ProviderOptions },
  ): Promise<TextResponse | { stoppedThinking: string }> {
    const total = AbortSignal.timeout(options.maxRequestMs ?? MAX_REQUEST_MS);
    const idle = idleTimer(timeoutMs);
    const runaway = new AbortController();
    const signals = [total, idle.signal, runaway.signal, ...(request.signal ? [request.signal] : [])];
    const signal = AbortSignal.any(signals);
    const warnings: string[] = [];
    try {
      // Streamed rather than sent whole, so a long reply from a thinking model only times out when it stalls.
      const result = streamText({
        model,
        system: options.cacheMarker
          ? { role: "system", content: request.system, providerOptions: options.cacheMarker }
          : request.system,
        messages: toModelMessages(request.messages, options.cacheMarker),
        maxOutputTokens: request.maxOutputTokens ?? options.defaultMaxOutputTokens,
        maxRetries: TRANSIENT_RETRIES,
        abortSignal: signal,
        providerOptions: optionsFor(request, quick),
        ...reasoningSetting(options.effort, request, quick),
        ...(request.tools ? { tools: toToolSet(request.tools) } : {}),
        // Collected and returned rather than printed, so clients decide whether to show them.
        onWarning: (event) => warnings.push(...event.warnings.map(formatWarning)),
        // Errors are thrown from the stream below instead of logged.
        onError: () => {},
        ...(request.json ? { output: rawJsonOutput(request.json, capabilities) } : {}),
      });
      const toolCalls: ToolCall[] = [];
      let thoughts = "";
      let thoughtTokens = 0;
      let isAnswering = false;
      const inline = new InlineThoughts();
      /** Passes a piece of reasoning on. True once the model has thought past its limit. */
      const think = (thought: string): boolean => {
        request.onReasoning?.(thought);
        if (thinkingLimit === undefined) return false;
        thoughts += thought;
        thoughtTokens += fractionalTokens(thought);
        return !isAnswering && thoughtTokens > thinkingLimit;
      };
      const maxReplyTokens = request.maxReplyTokens ?? Number.POSITIVE_INFINITY;
      let answered = "";
      let replyTokens = 0;
      const blankRun = new BlankRun();
      for await (const part of result.fullStream) {
        idle.reset();
        if (part.type === "text-delta" || part.type === "reasoning-delta") {
          replyTokens += fractionalTokens(part.text);
          if (replyTokens > maxReplyTokens) {
            runaway.abort();
            return {
              text: answered,
              usage: { outputTokens: Math.round(replyTokens) },
              finishReason: "length",
              warnings,
            };
          }
        }
        if (part.type === "tool-call") toolCalls.push(toToolCall(part));
        if (part.type === "error") throw part.error;
        if (part.type === "reasoning-delta" && part.text !== "") {
          if (!think(part.text)) continue;
          runaway.abort();
          return { stoppedThinking: thoughts };
        } else if (part.type === "text-delta" && part.text !== "") {
          const { thought, text } = inline.push(part.text);
          if (thought !== "" && think(thought)) {
            runaway.abort();
            return { stoppedThinking: thoughts };
          }
          if (text !== "") {
            isAnswering = true;
            answered += text;
            request.onText?.(text);
          }
          // The piece as it came: `inline` holds blanks back while nothing else has arrived.
          if (request.json && blankRun.push(part.text)) {
            runaway.abort();
            return {
              text: closeJson(answered),
              usage: { outputTokens: Math.round(replyTokens) },
              finishReason: "stop",
              warnings,
            };
          }
        } else if (part.type === "tool-input-start") {
          isAnswering = true;
        }
      }
      const [text, finishReason, usage] = await Promise.all([result.text, result.finishReason, result.totalUsage]);
      if (options.requiresCompletion && INCOMPLETE_REASONS.has(finishReason)) {
        throw new Error("the reply was interrupted before it was complete. Try again");
      }
      return {
        text,
        usage: {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
          cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
        },
        finishReason,
        warnings,
        ...(toolCalls.length === 0 ? {} : { toolCalls, turn: assistantTurn(await result.responseMessages) }),
      };
    } catch (err) {
      if (idle.signal.aborted) {
        throw new ProviderRequestError(id, t`no reply for ${formatSeconds(timeoutMs)}; the model stopped responding`, {
          cause: err,
          hasStalled: true,
        });
      }
      if (total.aborted) {
        const limit = formatSeconds(options.maxRequestMs ?? MAX_REQUEST_MS);
        throw new ProviderRequestError(
          id,
          t`request took longer than ${limit} while the model kept writing; it may be stuck repeating itself. Try again, or set a lower maxOutputTokens for this model`,
          { cause: err },
        );
      }
      if (request.signal?.aborted) throw new ProviderRequestError(id, t`request was aborted`, { cause: err });
      throw new ProviderRequestError(
        id,
        t`request failed: ${options.explainError?.(err) ?? streamedError(err) ?? errorMessage(err)}`,
        {
          cause: err,
          isRefused: isRefusal(err),
          hasBrokenOff: !(APICallError.isInstance(err) || RetryError.isInstance(err)),
        },
      );
    } finally {
      idle.stop();
    }
  }

  return { id, capabilities, generateText: generate };
}

/** What the calls stopped at the thinking limit thought in all, and about how much they sent. */
interface Stopped {
  thoughts: string;
  inputTokens: number;
}

function stopThinkingNote(thoughts: string, hasTools: boolean): string {
  return (
    "You have already thought about this, up to the limit on thinking. Your thoughts so far:\n" +
    `<thoughts>\n${thoughts}\n</thoughts>\n` +
    "Now act on them without thinking further: keep what they settle, and take the simplest option that fits the " +
    `request for anything still open. ${hasTools ? "Call the tools for everything you have decided on, all in this one reply: each file to read and each edit to make." : "Give the answer asked for above."}`
  );
}

/** How much of the first message tells one conversation from another for the cache. */
const KEY_START_CHARS = 2_000;

/**
 * The same for every request of one conversation, and for those of others that start alike: a hash of the system prompt
 * and the first of what the user says. A project's design documents come first in its prompts, so the next chunk, its
 * reviews and the parts of an explanation reach the servers that hold them already. With all of the first message in
 * the key, each of those paid for the documents in full.
 */
function conversationKey({ system, messages }: TextRequest): string {
  const first = messages[0];
  const start = first?.content.slice(0, Math.min(first.stablePrefixLength ?? KEY_START_CHARS, KEY_START_CHARS)) ?? "";
  const hash = createHash("sha256")
    .update(JSON.stringify([system, start]))
    .digest("hex");
  // OpenAI takes at most 64 characters.
  return `larkcode-${hash.slice(0, 32)}`;
}

/**
 * How much of a stopped call's thoughts stays in the conversation: the end, where the conclusions are. Every later
 * request sends them again.
 */
const KEPT_THOUGHTS_CHARS = 4_000;

/** `turn` with the end of `thoughts` as the reasoning that led to it. */
function withThoughts(turn: readonly ModelMessage[], thoughts: string): ModelMessage[] {
  return turn.map((message, i) => {
    if (i > 0 || message.role !== "assistant") return message;
    const content =
      typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    return {
      ...message,
      content: [{ type: "reasoning" as const, text: thoughts.slice(-KEPT_THOUGHTS_CHARS) }, ...content],
    };
  });
}

/** HTTP statuses that say the request itself is the problem, not the key, the limits or the server. */
const REFUSED_STATUSES: ReadonlySet<number | undefined> = new Set([400, 404, 422, 501]);

function isRefusal(err: unknown): boolean {
  return APICallError.isInstance(err) && REFUSED_STATUSES.has(err.statusCode);
}

/**
 * What a server said went wrong in the middle of its stream, when the SDK doesn't expect errors there: it then only
 * says that a piece of the stream isn't valid.
 */
function streamedError(err: unknown): string | undefined {
  if (!TypeValidationError.isInstance(err)) return undefined;
  return StreamedErrorSchema.safeParse(err.value).data?.error.message;
}

const StreamedErrorSchema = z.object({ error: z.object({ message: z.string().min(1) }) });

/** Statuses about the key, the account or the limits: asking again another way changes nothing. */
const ACCOUNT_STATUSES: ReadonlySet<number | undefined> = new Set([undefined, 401, 402, 403, 429]);

/** Whether a request may have failed because the model doesn't know one of its settings; some servers crash on it. */
function mayBeSetting(err: unknown): boolean {
  const cause = err instanceof ProviderRequestError ? err.cause : undefined;
  const failure = RetryError.isInstance(cause) ? cause.lastError : cause;
  return APICallError.isInstance(failure) && !ACCOUNT_STATUSES.has(failure.statusCode);
}

/** The SDK's thinking setting for a request; nothing where the model's default, or an off switch, applies. */
function reasoningSetting(
  effort: ThinkingEffort | undefined,
  request: TextRequest,
  quick: ProviderOptions,
): { reasoning?: ThinkingEffort } {
  if (effort === undefined || quick !== undefined) return {};
  return { reasoning: request.thinking === false ? "low" : effort };
}

/** The tools for the SDK, without anything to run them: a call ends the turn and goes back to the caller. */
function toToolSet(definitions: readonly ToolDefinition[]): ToolSet {
  return Object.fromEntries(
    definitions.map(({ name, description, input }) => [
      name,
      // No validation here: the caller checks each call and tells the model what is wrong with it.
      tool({ description, inputSchema: jsonSchema(z.toJSONSchema(input, { io: "input" }) as JsonSchema) }),
    ]),
  );
}

type JsonSchema = Extract<Parameters<typeof jsonSchema>[0], { type?: unknown }>;

function toToolCall(part: {
  toolCallId: string;
  toolName: string;
  input: unknown;
  invalid?: boolean;
  error?: unknown;
}): ToolCall {
  return {
    id: part.toolCallId,
    name: part.toolName,
    input: part.input,
    ...(part.invalid ? { problem: errorMessage(part.error) } : {}),
  };
}

/** The assistant's part of a reply. The SDK also answers calls it can't parse itself, which is the caller's to do. */
function assistantTurn(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.filter((message) => message.role === "assistant");
}

/**
 * The messages in the AI SDK's shape. With `cacheMarker`, the stable part of the first and the last user message
 * each end in a cache breakpoint: the first covers what every call of a step shares, the last what a retry or the
 * next round shares with the call before it.
 */
export function toModelMessages(messages: readonly Message[], cacheMarker?: ProviderOptions): ModelMessage[] {
  const first = messages.findIndex((m) => m.role === "user");
  const last = messages.findLastIndex((m) => m.role === "user");
  return messages.flatMap((message, i) =>
    toModelMessage(message, cacheMarker !== undefined && (i === first || i === last) ? cacheMarker : undefined),
  );
}

/**
 * A message in the AI SDK's shape. Tool results become a message of their own, ahead of the user's text, if any; an
 * assistant turn that called tools is sent back as the provider recorded it.
 */
export function toModelMessage(message: Message, cacheMarker?: ProviderOptions): ModelMessage[] {
  if (message.role === "assistant") return assistantMessages(message);
  const results = message.toolResults ?? [];
  if (results.length === 0) return [userMessage(message, cacheMarker)];
  const hasText = message.content !== "" || (message.images?.length ?? 0) > 0;
  return [
    {
      role: "tool",
      content: results.map(({ id, name, output, isError }) => ({
        type: "tool-result" as const,
        toolCallId: id,
        toolName: name,
        output: { type: isError ? ("error-text" as const) : ("text" as const), value: output },
      })),
      // The marker on the message applies to its last part.
      ...(cacheMarker && !hasText ? { providerOptions: cacheMarker } : {}),
    },
    ...(hasText ? [userMessage(message, cacheMarker)] : []),
  ];
}

function assistantMessages({ content, toolCalls = [], turn }: Message): ModelMessage[] {
  if (Array.isArray(turn)) return turn as ModelMessage[];
  if (toolCalls.length === 0) return [{ role: "assistant", content }];
  return [
    {
      role: "assistant",
      content: [
        ...(content === "" ? [] : [{ type: "text" as const, text: content }]),
        ...toolCalls.map(({ id, name, input }) => ({
          type: "tool-call" as const,
          toolCallId: id,
          toolName: name,
          input,
        })),
      ],
    },
  ];
}

/**
 * A user message in the AI SDK's shape: one with images becomes its text followed by one part per image. With
 * `cacheMarker`, the text is split where its stable part ends (all of it, when unset) and that part is marked.
 */
function userMessage(message: Message, cacheMarker?: ProviderOptions): ModelMessage {
  const images = message.images ?? [];
  if (images.length === 0 && cacheMarker === undefined) return { role: "user", content: message.content };
  return {
    role: "user",
    content: [
      ...textParts(message, cacheMarker),
      ...images.map((image) => ({ type: "image" as const, image: image.data, mediaType: image.mediaType })),
    ],
  };
}

function textParts(message: Message, cacheMarker: ProviderOptions | undefined): TextPart[] {
  if (cacheMarker === undefined) return [{ type: "text", text: message.content }];
  const split = message.stablePrefixLength ?? message.content.length;
  const stable = message.content.slice(0, split);
  const perCall = message.content.slice(split);
  return [
    ...(stable === "" ? [] : [{ type: "text" as const, text: stable, providerOptions: cacheMarker }]),
    ...(perCall === "" ? [] : [{ type: "text" as const, text: perCall }]),
  ];
}

/**
 * Asks the API for JSON but hands back the raw text. The SDK's own object output validates and throws on a bad
 * reply; `generateObject` instead feeds the problem back to the model and retries.
 */
function rawJsonOutput(format: JsonResponseFormat, capabilities: ModelCapabilities): OutputInterface<string, string> {
  const responseFormat = jsonResponseFormat(format, capabilities);
  return {
    name: "raw-json",
    responseFormat,
    parseCompleteOutput: async ({ text }) => text,
    parsePartialOutput: async ({ text }) => ({ partial: text }),
    createElementStreamTransform: () => undefined,
  };
}

/** An abort signal that fires after `ms` without a `reset`. */
function idleTimer(ms: number): { signal: AbortSignal; reset: () => void; stop: () => void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(`no reply for ${ms} ms`)), ms);
  };
  reset();
  return { signal: controller.signal, reset, stop: () => clearTimeout(timer) };
}

/** "180s", or "30 min" for whole minutes. */
function formatSeconds(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? t`${ms / 60_000} min` : `${ms / 1000}s`;
}

function jsonResponseFormat(
  format: JsonResponseFormat,
  capabilities: ModelCapabilities,
): OutputInterface<string, string>["responseFormat"] {
  switch (capabilities.structuredOutput) {
    case "native":
      return Promise.resolve(asSchema(format.schema).jsonSchema).then((schema) => ({
        type: "json" as const,
        schema,
        name: format.name,
      }));
    case "json-mode":
      return Promise.resolve({ type: "json" as const });
    case "prompt":
      return Promise.resolve({ type: "text" as const });
    default:
      return assertNever(capabilities.structuredOutput);
  }
}

function formatWarning(warning: Warning): string {
  switch (warning.type) {
    case "unsupported":
    case "compatibility":
      return `${warning.type} feature "${warning.feature}"${warning.details ? `: ${warning.details}` : ""}`;
    case "deprecated":
      return `deprecated setting "${warning.setting}": ${warning.message}`;
    case "other":
      return warning.message;
    default:
      return assertNever(warning);
  }
}
