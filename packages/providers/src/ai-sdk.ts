import { assertNever } from "@larkcode/schema";
import {
  asSchema,
  type LanguageModel,
  type ModelMessage,
  type OutputInterface,
  streamText,
  type TextPart,
  type Warning,
} from "ai";
import { errorMessage, ProviderRequestError } from "./errors.js";
import type {
  FinishReason,
  JsonResponseFormat,
  Message,
  ModelCapabilities,
  ModelProvider,
  TextRequest,
  TextResponse,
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

  async function generate(request: TextRequest): Promise<TextResponse> {
    const total = AbortSignal.timeout(options.maxRequestMs ?? MAX_REQUEST_MS);
    const idle = idleTimer(timeoutMs);
    const signals = [total, idle.signal, ...(request.signal ? [request.signal] : [])];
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
        providerOptions: request.thinking === false ? (options.noThinkingOptions ?? providerOptions) : providerOptions,
        // Collected and returned rather than printed, so clients decide whether to show them.
        onWarning: (event) => warnings.push(...event.warnings.map(formatWarning)),
        // Errors are thrown from the stream below instead of logged.
        onError: () => {},
        ...(request.json ? { output: rawJsonOutput(request.json, capabilities) } : {}),
      });
      for await (const part of result.fullStream) {
        idle.reset();
        if (part.type === "error") throw part.error;
        if (part.type === "reasoning-delta" && part.text !== "") request.onReasoning?.(part.text);
        else if (part.type === "text-delta" && part.text !== "") request.onText?.(part.text);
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
      });
    } finally {
      idle.stop();
    }
  }

  return { id, capabilities, generateText: generate };
}

/**
 * The messages in the AI SDK's shape. With `cacheMarker`, the stable part of the first and the last user message
 * each end in a cache breakpoint: the first covers what every call of a step shares, the last what a retry or the
 * next round shares with the call before it.
 */
export function toModelMessages(messages: readonly Message[], cacheMarker?: ProviderOptions): ModelMessage[] {
  const first = messages.findIndex((m) => m.role === "user");
  const last = messages.findLastIndex((m) => m.role === "user");
  return messages.map((message, i) =>
    toModelMessage(message, cacheMarker !== undefined && (i === first || i === last) ? cacheMarker : undefined),
  );
}

/**
 * A message in the AI SDK's shape: a user message with images becomes its text followed by one part per image. With
 * `cacheMarker`, the text is split where its stable part ends (all of it, when unset) and that part is marked.
 */
export function toModelMessage(message: Message, cacheMarker?: ProviderOptions): ModelMessage {
  if (message.role === "assistant") return { role: "assistant", content: message.content };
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
