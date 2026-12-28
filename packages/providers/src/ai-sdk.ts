import { createHash } from "node:crypto";
import { assertNever, type ThinkingEffort } from "@larkcode/schema";
import {
  APICallError,
  asSchema,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  type OutputInterface,
  streamText,
  type TextPart,
  type ToolSet,
  tool,
  type Warning,
} from "ai";
import { z } from "zod";
import { errorMessage, ProviderRequestError } from "./errors.js";
import { estimateRequestTokens, fractionalTokens } from "./prompt-size.js";
import { withPerCallText } from "./structured.js";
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
  /** Used instead of `providerOptions` for a request with `thinking: false`; unset where thinking can't be turned off. */
  noThinkingOptions?: ProviderOptions;
  /**
   * About how many tokens the model may think before it answers. A model that reaches it is stopped and asked again
   * with what it thought so far and thinking switched off, for APIs that ignore a limit of their own. Given about how
   * many tokens the prompt is, since that is what stopping costs: it is sent again, and rarely from the cache. Needs
   * `noThinkingOptions` and a model that streams its reasoning; unset, nothing is stopped.
   */
  thinkingLimit?: (promptTokens: number) => number;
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

  function optionsFor(request: TextRequest): ProviderOptions {
    const chosen = request.thinking === false ? (options.noThinkingOptions ?? providerOptions) : providerOptions;
    if (!options.usesCacheKey) return chosen;
    return { ...chosen, openai: { ...chosen?.openai, promptCacheKey: conversationKey(request) } };
  }

  async function generate(request: TextRequest): Promise<TextResponse> {
    const limit =
      request.thinking === false || !options.noThinkingOptions
        ? undefined
        : options.thinkingLimit?.(estimateRequestTokens(request));
    const response = await attempt(request, limit);
    return "stoppedThinking" in response ? answerFrom(response.stoppedThinking, request) : response;
  }

  /** Asks again after the model thought up to its limit, for an answer that builds on those thoughts. */
  async function answerFrom(thoughts: string, request: TextRequest): Promise<TextResponse> {
    const messages = withPerCallText(request.messages, stopThinkingNote(thoughts, request.tools !== undefined));
    const response = (await attempt({ ...request, messages, thinking: false }, undefined)) as TextResponse;
    const { usage, turn } = response;
    const thoughtTokens = Math.ceil(fractionalTokens(thoughts));
    return {
      ...response,
      // The stopped call reports no usage, but its thinking is billed.
      usage: { ...usage, outputTokens: (usage.outputTokens ?? 0) + thoughtTokens },
      // Its input isn't added: callers read `inputTokens` as the size of the prompt.
      stopped: { inputTokens: estimateRequestTokens(request), outputTokens: thoughtTokens },
      // Sent back with the tools' results, so the model doesn't think it all through again.
      ...(turn === undefined ? {} : { turn: withThoughts(turn as ModelMessage[], thoughts) }),
    };
  }

  /** One call. With `thinkingLimit`, a model that thinks past it is stopped, and only its thoughts are returned. */
  async function attempt(
    request: TextRequest,
    thinkingLimit: number | undefined,
  ): Promise<TextResponse | { stoppedThinking: string }> {
    const total = AbortSignal.timeout(options.maxRequestMs ?? MAX_REQUEST_MS);
    const idle = idleTimer(timeoutMs);
    const overthinking = new AbortController();
    const signals = [total, idle.signal, overthinking.signal, ...(request.signal ? [request.signal] : [])];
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
        providerOptions: optionsFor(request),
        ...reasoningSetting(options, request),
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
      for await (const part of result.fullStream) {
        idle.reset();
        if (part.type === "tool-call") toolCalls.push(toToolCall(part));
        if (part.type === "error") throw part.error;
        if (part.type === "reasoning-delta" && part.text !== "") {
          request.onReasoning?.(part.text);
          if (thinkingLimit === undefined) continue;
          thoughts += part.text;
          thoughtTokens += fractionalTokens(part.text);
          if (!isAnswering && thoughtTokens > thinkingLimit) {
            overthinking.abort();
            return { stoppedThinking: thoughts };
          }
        } else if (part.type === "text-delta" && part.text !== "") {
          isAnswering = true;
          request.onText?.(part.text);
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
        throw new ProviderRequestError(id, `no reply for ${formatSeconds(timeoutMs)}; the model stopped responding`, {
          cause: err,
        });
      }
      if (total.aborted) {
        const limit = formatSeconds(options.maxRequestMs ?? MAX_REQUEST_MS);
        throw new ProviderRequestError(
          id,
          `request took longer than ${limit} while the model kept writing; it may be stuck repeating itself. ` +
            "Try again, or set a lower maxOutputTokens for this model",
          { cause: err },
        );
      }
      if (request.signal?.aborted) throw new ProviderRequestError(id, "request was aborted", { cause: err });
      throw new ProviderRequestError(id, `request failed: ${options.explainError?.(err) ?? errorMessage(err)}`, {
        cause: err,
        isRefused: isRefusal(err),
      });
    } finally {
      idle.stop();
    }
  }

  return { id, capabilities, generateText: generate };
}

function stopThinkingNote(thoughts: string, hasTools: boolean): string {
  return (
    "You have already thought about this, up to the limit on thinking. Your thoughts so far:\n" +
    `<thoughts>\n${thoughts}\n</thoughts>\n` +
    "Now act on them without thinking further: keep what they settle, and take the simplest option that fits the " +
    `request for anything still open. ${hasTools ? "Call the tools for your next step." : "Give the answer asked for above."}`
  );
}

/** The same for every request of one conversation: a hash of how it starts. */
function conversationKey({ system, messages }: TextRequest): string {
  const first = messages[0];
  const start = first?.content.slice(0, first.stablePrefixLength) ?? "";
  const hash = createHash("sha256")
    .update(JSON.stringify([system, start]))
    .digest("hex");
  // OpenAI takes at most 64 characters.
  return `larkcode-${hash.slice(0, 32)}`;
}

/** `turn` with `thoughts` as the reasoning that led to it. */
function withThoughts(turn: readonly ModelMessage[], thoughts: string): ModelMessage[] {
  return turn.map((message, i) => {
    if (i > 0 || message.role !== "assistant") return message;
    const content =
      typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    return { ...message, content: [{ type: "reasoning" as const, text: thoughts }, ...content] };
  });
}

/** HTTP statuses that say the request itself is the problem, not the key, the limits or the server. */
const REFUSED_STATUSES: ReadonlySet<number | undefined> = new Set([400, 404, 422, 501]);

function isRefusal(err: unknown): boolean {
  return APICallError.isInstance(err) && REFUSED_STATUSES.has(err.statusCode);
}

/** The SDK's thinking setting for a request; nothing where the model's default, or an off switch, applies. */
function reasoningSetting(
  { effort, noThinkingOptions }: AiSdkProviderOptions,
  request: TextRequest,
): { reasoning?: ThinkingEffort } {
  if (effort === undefined) return {};
  if (request.thinking !== false) return { reasoning: effort };
  return noThinkingOptions === undefined ? { reasoning: "low" } : {};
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
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000}s`;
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
